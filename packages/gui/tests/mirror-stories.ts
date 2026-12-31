import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { MethodName } from '@rucher/protocol';
import { bootHost, type Host, soon } from './mirror-host.ts';
import { STORY_KEYS } from './mirror-keys.ts';

let host: Host | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

export async function boot(options?: Parameters<typeof bootHost>[0]): Promise<Host> {
  host = await bootHost(options);
  return host;
}

export function story(
  id: keyof typeof STORY_KEYS,
  title: string,
  options: Parameters<typeof bootHost>[0],
  run: (h: Host, step: Step) => Promise<void>,
): void {
  const keys = STORY_KEYS[id];
  test(
    title,
    async () => {
      const h = await boot(options);
      const done: string[] = [];
      await run(h, async (key, act) => {
        const result = await act();
        await h.check(key);
        done.push(key);
        return result;
      });
      expect(keys.filter((key) => !done.includes(key))).toEqual([]);
      // Nothing follows the last step, to catch what came after its check.
      await h.check('the end', 500);
    },
    120_000,
  );
}

export type Step = <T>(key: string, act: () => T | Promise<T>) => Promise<T>;

export async function open(h: Host, name = 'cart'): Promise<string> {
  const { session } = await h.request('session.create', {
    workspace: 'shop',
    name,
    kind: 'active',
  });
  await h.watch(session.id);
  await h.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hello' });
  return session.id;
}

export const call = <M extends MethodName>(h: Host, method: M, params: object) =>
  h.request(method, { session: h.session(), ...params } as never);

export const say = (h: Host, text: string, agent?: string) =>
  call(h, 'chat.send', { target: agent ? { to: 'agent', name: agent } : { to: 'main' }, text });

export const cold = (name: string, kind = 'research') => ({
  name,
  task: `${name} task`,
  kind,
  mode: 'cold',
  mission: 'Look around',
});

export async function start(h: Host, name: string, kind = 'research'): Promise<void> {
  await call(h, 'agent.create', cold(name, kind));
  await vi.waitFor(async () => {
    const row = await h.agentRow(name);
    expect(h.runnerOf(row!.id!)?.sent.length).toBeGreaterThan(0);
  }, soon);
}

export const items = async (h: Host) => (await call(h, 'pending.list', {})) as { items: Item[] };
export type Item = {
  id: string;
  type: string;
  agent?: string;
  options: { id: string; role?: string }[];
};

export async function item(h: Host, match: (item: Item) => boolean): Promise<Item> {
  return vi.waitFor(async () => {
    const found = (await items(h)).items.find(match);
    expect(found).toBeDefined();
    return found!;
  }, soon);
}

export const QUESTION = { text: 'Which store?', recommendation: 'Redis', alternatives: ['Memory'] };
export const FINDING = { severity: 'to_fix', text: 'No expiry' };

const planStep = (id: string, title: string) =>
  `  - { id: ${id}, title: ${title}, kind: research, brief: { goal: g, why: w, done: d } }`;
export const PLAN = `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${planStep('s1', 'alpha')}\n${planStep('s2', 'bravo')}\n\`\`\`\n`;

export async function planned(h: Host, name: string): Promise<string> {
  await start(h, name, 'plan');
  await h.handIn(name, {}, PLAN);
  return name;
}

export async function approve(h: Host, name: string): Promise<void> {
  const waiting = await item(h, (one) => one.agent === name);
  const option = waiting.options.find((one) => one.id.startsWith('approve:'))!;
  await call(h, 'pending.reply', { item: waiting.id, option: option.id });
}

export const jobOf = async (h: Host, name: string): Promise<number> => {
  const row = await vi.waitFor(async () => {
    const found = await h.agentRow(name);
    expect(found?.step).toBeDefined();
    return found!;
  }, soon);
  return row.step!.job;
};

const edit = (folder: string, line: number, word: string) => {
  const path = join(folder, 'mod.txt');
  const lines = readFileSync(path, 'utf8').split('\n');
  lines[line - 1] = `line ${line} ${word}`;
  writeFileSync(path, lines.join('\n'));
};

// An implement agent which changed one line of its worktree and handed in.
export async function changed(h: Host, name: string, line: number, userToo = false): Promise<void> {
  await start(h, name, 'implement');
  const row = await h.agentRow(name);
  edit(h.runnerOf(row!.id!).opts.cwd, line, name);
  if (userToo) edit(h.repo, line, 'USER');
  await h.handIn(name);
}

export async function applyState(h: Host, name: string, state: string): Promise<number> {
  return vi.waitFor(async () => {
    const { repos } = (await call(h, 'apply.status', {})) as {
      repos: { queue: Entry[]; stack: Entry[] }[];
    };
    const all = repos.flatMap((repo) => [...repo.queue, ...repo.stack]);
    const found = all.find((entry) => entry.agent === name && entry.state === state);
    expect(found, `${name} ${state}`).toBeDefined();
    return found!.id;
  }, soon);
}
type Entry = { id: number; agent: string; state: string };
