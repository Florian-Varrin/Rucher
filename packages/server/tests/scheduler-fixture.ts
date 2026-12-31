import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import { databasePath } from '@rucher/system';
import { bootHost } from './bare-host.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

export const step = (id: string, title: string, fields: string) =>
  `  - { id: ${id}, title: ${title}, ${fields}, brief: { goal: g, why: w, done: d } }`;

export const plan = (...steps: string[]) =>
  `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${steps.join('\n')}\n\`\`\`\n`;

export const AUTO = { waves: { launch: 'auto' } };

export async function boot(global?: object) {
  const host = await bootHost(global);
  cleanups.push(() => host.stop());
  let client: Awaited<ReturnType<typeof connectOrSpawn>>;
  const connect = async () => {
    client = await connectOrSpawn({
      socketPath: host.socketPath,
      clientInfo: { name: 'test' },
    });
  };
  await connect();
  cleanups.unshift(() => client.close());
  const { session } = await client!.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;

  const db = <T>(run: (db: DatabaseSync) => T): T => {
    const open = new DatabaseSync(databasePath(host.env), { timeout: 5_000 });
    try {
      return run(open);
    } finally {
      open.close();
    }
  };
  // Each step's status, and how many agents bear its name.
  const steps = () =>
    db((open) =>
      Object.fromEntries(
        (
          open.prepare('SELECT id, status FROM job_steps ORDER BY position').all() as {
            id: string;
            status: string;
          }[]
        ).map((row) => [row.id, row.status]),
      ),
    );
  const named = () =>
    db((open) =>
      (
        open.prepare("SELECT name FROM agents WHERE role = 'agent' ORDER BY id").all() as {
          name: string;
        }[]
      ).map((row) => row.name),
    );
  const job = () =>
    db((open) => Number((open.prepare('SELECT job FROM job_steps').get() as { job: number }).job));

  const runnersOf = (name: string) =>
    host.harness.runners.filter((runner) =>
      runner.sent[0]?.text.startsWith(`You are agent \`${name}\``),
    );
  const started = (name: string) =>
    expect.poll(() => runnersOf(name).length, { timeout: 5_000 }).toBeGreaterThan(0);
  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const pending = async () => (await client.request('pending.list', { session: id })).items;
  const reply = async (item: string, option: string) =>
    client.request('pending.reply', { session: id, item, option });
  const status = (name: string) =>
    db(
      (open) =>
        (
          open.prepare('SELECT status FROM agents WHERE name = ? ORDER BY id DESC').get(name) as {
            status: string;
          }
        ).status,
    );
  const handIn = async (name: string, extra: object = {}) => {
    const report = host.write(name, extra && 'plan' in extra ? String(extra.plan) : 'Done.\n');
    const { plan: _, ...rest } = extra as { plan?: string };
    await say(`call agent_done ${JSON.stringify({ name, report_path: report, ...rest })}`, name);
    await expect.poll(() => status(name), { timeout: 5_000 }).not.toBe('running');
  };
  const change = (name: string, file: string) => {
    const runner = runnersOf(name)[0]!;
    writeFileSync(join(runner.opts.cwd, file), `${file}\n`);
  };
  const apply = async (name: string) => {
    await client.request('apply.enqueue', { session: id, agents: [name] });
    await expect.poll(() => status(name), { timeout: 10_000 }).toBe('test');
  };
  const approve = async (content: string) => {
    await client.request('agent.create', {
      session: id,
      name: 'ttl',
      task: 'Plan the ttl',
      kind: 'plan',
      mode: 'cold',
      mission: 'Plan the ttl',
    });
    await started('ttl');
    await handIn('ttl', { plan: content });
    const item = (await pending()).find((entry) => entry.agent === 'ttl')!;
    await reply(item.id, 'approve:1');
  };
  const restart = async (between?: () => void) => {
    client.close();
    await host.restart(between);
    await connect();
    await client.request('session.resume', { session: id });
  };
  return {
    client: () => client,
    host,
    id,
    db,
    steps,
    named,
    job,
    runnersOf,
    started,
    say,
    pending,
    reply,
    handIn,
    status,
    change,
    apply,
    approve,
    restart,
  };
}

export const implement = (id: string, title: string, more = '') =>
  step(id, title, `kind: implement${more}`);

export const research = (id: string, title: string, more = '') =>
  step(id, title, `kind: research${more}`);

// As an approval left a plan when it was the yes of its first wave only.
export const unconfirm = (s: Awaited<ReturnType<typeof boot>>) =>
  s.db((open) => open.exec("DELETE FROM events WHERE type = 'steps_confirmed'"));

export const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
