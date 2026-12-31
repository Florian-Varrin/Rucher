import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, vi } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import { pointsDecider } from '@rucher/core';
import { databasePath, type MachineMonitor } from '@rucher/system';
import { bootHost } from './bare-host.ts';
import type { FakeRunner } from './fake-harness.ts';

export const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

export const step = (id: string, title: string, more = '') =>
  `  - { id: ${id}, title: ${title}, kind: research, brief: { goal: g, why: w, done: d }${more} }`;

export const plan = (...steps: string[]) =>
  `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${steps.join('\n')}\n\`\`\`\n`;

export const TWO = plan(step('s1', 'alpha'), step('s2', 'bravo'));

// A later step reads both reports, so reading one does not close its agent.
export const KEPT = plan(
  step('s1', 'alpha'),
  step('s2', 'bravo'),
  step('s3', 'carol', ', deps: [s1, s2]'),
);

export const soon = { timeout: 8_000 };

const idleMachine = (): MachineMonitor => ({
  start: () => undefined,
  stop: () => undefined,
  sample: () => Promise.resolve(),
  reading: () => ({
    at: Date.now(),
    processors: 8,
    memory: { total: 100, available: 80 },
    sensors: [],
  }),
  heldFor: () => 0,
  aboveFor: () => 0,
  track: () => undefined,
  usage: () => [],
  trackCommand: () => {},
  useOf: () => undefined,
  commands: () => [],
  onReading: () => () => undefined,
});

export const quiet = () => new Promise((resolve) => setTimeout(resolve, 700));

interface Row {
  id: number;
  name: string;
  job: number;
  status: string;
  harness_ref: string | null;
  stop_cause: string | null;
}

export async function boot({
  talk = true,
  fork = true,
  closeTimeoutMs = 1_000,
  points = 0,
  equivalents = {} as Record<string, string>,
  // Whether the server resumes by itself what it was running when it stopped.
  resumeCut = true,
} = {}) {
  // With points, the plain rule decides who starts, on a quiet made-up computer.
  const host = await bootHost(
    {
      waves: { launch: 'auto' },
      tokens: { equivalents },
      ...(points ? { machine: { points } } : {}),
    },
    {
      wakeDelayMs: 250,
      closeTimeoutMs,
      resumeCut,
      ...(points ? { decider: pointsDecider, machine: idleMachine() } : {}),
    },
  );
  cleanups.push(() => host.stop());
  host.harness.capabilities.fork = fork;
  if (equivalents['claude-code/none']) {
    host.harness.models = () => Promise.resolve([{ id: 'haiku', resolved: 'claude-haiku-4-5' }]);
  }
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
  const rows = (where: string) =>
    db((open) => open.prepare(`SELECT * FROM agents WHERE ${where}`).all() as unknown as Row[]);
  const leads = () => rows("role = 'orchestrator' ORDER BY id");
  const lead = () => leads().at(-1)!;
  const agent = (name: string) => rows(`name = '${name}'`).at(-1)!;
  const owner = () =>
    db((open) => (open.prepare('SELECT owner FROM jobs').get() as { owner: string }).owner);
  const runnersOf = (name: string) => {
    const found = agent(name)?.id;
    return host.harness.runners.filter((runner) => runner.opts.agent?.id === found);
  };
  const sent = (name: string) =>
    runnersOf(name).flatMap((runner) => runner.sent.map((input) => input.text));
  const wakes = () => sent(lead().name).filter((text) => text.startsWith('<rucher-wake'));
  const main = () => host.harness.runners.find((runner) => !runner.opts.agent)!;
  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const pending = async () => (await client.request('pending.list', { session: id })).items;
  const reply = (item: string, option: string) =>
    client.request('pending.reply', { session: id, item, option });
  const started = (name: string) =>
    expect.poll(() => runnersOf(name).length, soon).toBeGreaterThan(0);
  const handIn = async (name: string, extra: object = {}, report = 'Done.\n') => {
    const path = host.write(name, report);
    await say(`call agent_done ${JSON.stringify({ name, report_path: path, ...extra })}`, name);
    await expect.poll(() => agent(name).status, soon).not.toBe('running');
  };
  const approve = async (
    content = TWO,
    {
      name = 'ttl',
      job,
      before,
      typed,
    }: { name?: string; job?: number; before?: () => unknown; typed?: string } = {},
  ) => {
    if (talk) await say('hello');
    await client.request('agent.create', {
      session: id,
      name,
      task: 'Plan the ttl',
      kind: 'plan',
      mode: 'cold',
      mission: 'Plan the ttl',
      ...(job ? { job } : {}),
      ...(typed ? { typed } : {}),
    });
    await started(name);
    await handIn(name, {}, content);
    await before?.();
    const item = (await pending()).find((entry) => entry.agent === name)!;
    await reply(item.id, 'approve:1');
  };
  // The orchestrator has had its first turn and rests.
  const led = async (content = TWO) => {
    await approve(content);
    await expect.poll(() => runnersOf(lead().name)[0]?.closed, soon).toBe(true);
    await started('alpha');
  };
  // The session stays closed; `between` changes Carnet while no server runs.
  const reboot = async (between?: () => void) => {
    client.close();
    await host.restart(between);
    await connect();
  };
  const restart = async () => {
    await reboot();
    await client.request('session.resume', { session: id });
  };
  // Runs tools as the orchestrator and answers what it read.
  const call = async (name: string, args: object) => {
    const replies: string[] = [];
    const off = client.on('chat.message', (message) => {
      if (message.agent === lead().name && message.role === 'assistant') replies.push(message.text);
    });
    await say(`call ${name} ${JSON.stringify(args)}`, lead().name);
    await expect.poll(() => replies.length, soon).toBeGreaterThan(0);
    off();
    return replies.join('\n');
  };
  return {
    client: () => client,
    host,
    id,
    db,
    rows,
    leads,
    lead,
    agent,
    owner,
    runnersOf,
    sent,
    wakes,
    main,
    say,
    pending,
    reply,
    started,
    handIn,
    approve,
    led,
    restart,
    reboot,
    call,
  };
}

// A turn that stays open until its permission is answered.
export async function busy(s: Awaited<ReturnType<typeof boot>>): Promise<FakeRunner> {
  await s.say('ask hold on', s.lead().name);
  await expect
    .poll(() => s.runnersOf(s.lead().name).at(-1)!.sent.at(-1)!.text, soon)
    .toContain('hold on');
  return s.runnersOf(s.lead().name).at(-1)!;
}

export const release = (s: Awaited<ReturnType<typeof boot>>) =>
  s
    .client()
    .request('pending.list', { session: s.id })
    .then(async ({ items }) => {
      const item = items.find((entry) => entry.type === 'permission')!;
      await s.reply(item.id, item.options[0]!.id);
    });

export type Booted = Awaited<ReturnType<typeof boot>>;

export const read = (s: Booted) =>
  s
    .main()
    .sent.map((input) => input.text)
    .join('\n');

const brief = { goal: 'g', why: 'w', done: 'd' };

export const research = (id: string, title: string, more: object = {}) => ({
  id,
  title,
  kind: 'research',
  brief,
  ...more,
});

export const review = (id: string, title: string, of: string) =>
  research(id, title, { kind: 'review', target: of, loop: { back: of, rounds: 2 } });

export const jobLine = async (s: Booted) =>
  (await s.client().request('chat.history', { session: s.id })).jobs?.find((line) => line.block);

export const held = async (s: Booted) =>
  (await s.pending()).find((item) => item.id.startsWith('gesture:'));

export const building = (id: string, title: string) => research(id, title, { kind: 'implement' });

export async function handInChange(s: Booted, name: string) {
  await s.started(name);
  const { isolated_space } = s.db(
    (open) =>
      open.prepare('SELECT isolated_space FROM agents WHERE name = ?').get(name) as {
        isolated_space: string;
      },
  );
  writeFileSync(join(isolated_space, `${name}.txt`), 'x\n');
  await s.handIn(name);
  return isolated_space;
}

export const applyItem = async (s: Booted, name: string) =>
  (await s.pending()).find((item) => item.agent === name)?.expected;

export const words = (s: Booted) =>
  s.db((open) =>
    (open.prepare('SELECT handover FROM jobs ORDER BY id').all() as { handover: string | null }[])
      .map((row) => row.handover)
      .map((handover) => handover && (JSON.parse(handover) as object)),
  );

export const BUILD = plan(step('s1', 'alpha'), step('s2', 'bravo')).replace(
  'research',
  'implement',
);

// Cut in a turn, with a message it has not read.
export async function cutLead(s: Booted, limit: { until?: string; models?: string[] }) {
  await s.led();
  const name = s.lead().name;
  const before = s.runnersOf(name).length;
  await s.say('open', name);
  await expect.poll(() => s.runnersOf(name)[before]?.sent.length ?? 0, soon).toBeGreaterThan(0);
  const runner = s.runnersOf(name)[before]!;
  runner.holding = true;
  const unsent: string[] = [];
  s.client().on('chat.withdrawn', ({ reason }) => unsent.push(reason));
  await s.say('keep the ttl short', name);
  await expect.poll(() => runner.unread.length, soon).toBe(1);
  runner.outOfTokens(limit);
  await expect.poll(() => runner.closed, soon).toBe(true);
  const later = () => s.runnersOf(name).slice(before + 1);
  const got = () =>
    later()
      .flatMap((one) => one.sent)
      .filter((input) => input.text.includes('keep the ttl short')).length;
  return { name, later, got, unsent };
}

export const ask = async (s: Booted) =>
  (await s.pending()).find((item) => item.id.startsWith('limit:'));
