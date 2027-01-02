import { expect, test, vi } from 'vite-plus/test';
import { type Client, ERROR_CODES, memoryTransportPair, ProtocolError } from '@rucher/protocol';
import { suggest } from '../src/chat/complete.ts';
import { createPresetSend } from '../src/chat/preset-send.ts';
import { createChat, threadKey } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { summaryLine, sourcesLine, emptyForm, type Suggestion } from '../src/launch/launch.ts';
import { serveMock } from '../src/mock/server.ts';
import { createPalette } from '../src/palette/results.ts';
import type { Platform } from '../src/platform/index.ts';
import { actionCall, type Preset } from '../src/shell/actions.ts';
import { COMMANDS } from '../src/shell/commands.ts';
import {
  createPresets,
  launchPreset,
  presetsOf,
  type PresetsListed,
} from '../src/shell/presets.ts';
import { host } from './command-host.ts';

const row = (name: string, over: Partial<PresetsListed['presets'][number]> = {}) => ({
  name,
  layer: 'user' as const,
  path: `/p/${name}.md`,
  valid: true,
  kind: 'plan',
  mode: 'fork' as const,
  run: null,
  level: null,
  text: '',
  ...over,
});

const LISTED: PresetsListed = {
  presets: [
    row('feature'),
    row('vim'),
    row('gui'),
    row('compact'),
    row('next'),
    row('bad', { valid: false }),
  ],
  problems: [
    { name: 'bad', layer: 'user', path: '/p/bad.md', message: 'mode: fork or cold' },
    { name: 'fix', layer: 'user', path: '/p/fix.md', message: 'kind is required' },
  ],
  warnings: [],
};

const presets = presetsOf(LISTED, COMMANDS, true);
const refusal = (name: string) => presets.find((each) => each.name === name)?.refusal;

test('a preset taken by an action or with a problem is listed with its reason', () => {
  expect(refusal('feature')).toBeUndefined();
  expect(refusal('next')).toBeUndefined();
  expect(refusal('vim')).toContain('/vim runs /gui:vim');
  expect(refusal('compact')).toContain('/session:compact');
  expect(refusal('gui')).toContain('names a group of actions');
  expect(refusal('bad')).toContain('mode: fork or cold (/p/bad.md)');
  expect(refusal('fix')).toContain('kind is required');
});

const call = (line: string, list: readonly Preset[] = presets) =>
  actionCall(line, COMMANDS, host(), list);

test('/name launches a preset, never without a mission', () => {
  expect(call('/feature add CSV export')).toEqual({
    type: 'preset',
    name: 'feature',
    mission: 'add CSV export',
  });
  expect(call('/feature   ')).toMatchObject({ type: 'notice' });
  expect(call('/next step')).toMatchObject({ type: 'preset' });
  expect(call('/vim')).toMatchObject({ type: 'run' });
  expect(call('/fix it')).toMatchObject({ type: 'replaced', name: 'fix' });
  expect(call('/feature x', presetsOf(LISTED, COMMANDS, false))).toMatchObject({
    type: 'replaced',
    text: 'Presets launch in a server session.',
  });
});

const harness = {
  name: 'Claude Code',
  commands: async () => [
    { name: 'feature', description: 'a skill' },
    { name: 'fix', description: 'a skill' },
    { name: 'x:feature', description: 'a plugin skill' },
  ],
};

async function popup(text: string, list: readonly Preset[] = presets) {
  const found = await suggest(text, {
    commands: COMMANDS,
    host: host(),
    agents: [],
    presets: list,
    harness,
  });
  return found?.rows.map(({ label, group }) => `${group}:${label}`) ?? null;
}

test('the popup shows a preset once, first when typed whole', async () => {
  expect(await popup('/feature')).toEqual([
    'Presets:/feature',
    'Claude Code:/x:feature',
    'Rucher:/agent:launch feature',
  ]);
  expect((await popup('/'))?.filter((each) => each.endsWith(':/feature'))).toEqual([
    'Presets:/feature',
  ]);
  // A preset that cannot be launched leaves the harness its command.
  expect(await popup('/fix')).toContain('Claude Code:/fix');
  expect(await popup('/vim')).toEqual(['Rucher:/gui:vim', 'Presets:/vim']);
  expect(await popup('/feature', presetsOf(LISTED, COMMANDS, false))).toContain(
    'Claude Code:/feature',
  );
});

function palette(answer: string | null = null, over: Parameters<typeof host>[0] = {}) {
  const launched: string[] = [];
  const closed: string[] = [];
  const kept: string[][] = [];
  const registry = {
    commands: COMMANDS,
    host: host(over),
    presets: {
      list: presets,
      launch: async (name: string, mission: string) => {
        launched.push(`${name} ${mission}`);
        return answer;
      },
    },
  };
  const made = createPalette(() => ({ registry, goto: [], recents: [], current: 's1' }), {
    close: () => closed.push('closed'),
    open: () => {},
    resume: () => {},
    refused: () => {},
    unlaunched: (...args) => void kept.push(args),
  });
  const enter = async (text: string) => {
    made.reset(text);
    made.key({ key: 'Enter', preventDefault: () => {} });
    await new Promise((done) => setTimeout(done));
  };
  return { made, launched, closed, kept, enter };
}

test('the palette lists presets and launches one with its mission', async () => {
  const { made, launched, closed, enter } = palette();
  made.reset('/');
  expect(made.groups.value.map((group) => group.name)).toEqual(['Actions', 'Presets']);
  await enter('/feat');
  expect(made.state.text).toBe('/feature ');
  await enter('/feature ');
  expect(made.state.notice).toContain('needs a mission');
  await enter('/vim');
  expect(launched).toEqual([]);
  expect(closed).toEqual(['closed']);
  expect(made.state.notice).toBeNull();
  closed.length = 0;
  await enter('feature add CSV export');
  expect(launched).toEqual(['feature add CSV export']);
  expect(closed).toEqual(['closed']);
  made.stop();
});

test('a refused launch keeps the palette and its text', async () => {
  const { made, closed, enter } = palette('No fork now');
  await enter('/feature add CSV export');
  expect(made.state.text).toBe('/feature add CSV export');
  expect(made.state.notice).toBe('No fork now');
  expect(closed).toEqual([]);
  made.stop();
});

test('presets are read for a workspace, and again when told', async () => {
  const asked: unknown[] = [];
  let changed: (payload: { workspace?: string }) => void = () => {};
  const client = {
    request: async (_: string, params: unknown) => {
      asked.push(params);
      return LISTED;
    },
    on: (_: string, listener: typeof changed) => {
      changed = listener;
      return () => {};
    },
  } as unknown as Client;
  const store = createPresets();
  store.attach(client);
  await store.load('shop');
  changed({ workspace: 'docs' });
  changed({ workspace: 'shop' });
  expect(asked).toEqual([{ workspace: 'shop' }, { workspace: 'shop' }]);
  void store.load('docs');
  expect(store.state.listed).toBeNull();
});

test('the mock lists presets, launches one and refuses a broken one', async () => {
  const platform: Platform = {
    id: 'web',
    connect: async () => {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return client;
    },
    startServer: async () => {},
    notify: () => {},
  };
  const desk = createDesk(platform);
  await desk.start();
  const session = desk.state.sessions[0]!.id;
  const said: string[] = [];
  const notice = { show: (text: string) => void said.push(text) };
  expect((await desk.request('presets.list', {})).presets[0]!.name).toBe('feature');
  const request = vi.spyOn(desk, 'request');
  expect(await launchPreset(desk, notice, session, 'feature', 'add CSV export')).toBeNull();
  expect(request).toHaveBeenCalledWith(
    'agent.create',
    expect.objectContaining({ typed: 'add CSV export' }),
  );
  expect(said).toEqual(['add-csv-export launched']);
  expect(await launchPreset(desk, notice, session, 'fix', 'x')).toContain('No preset named fix');
  const typed = '/feature add CSV\nand PDF';
  await launchPreset(desk, notice, session, 'feature', 'add CSV\nand PDF', typed);
  expect(request).toHaveBeenLastCalledWith(
    'agent.create',
    expect.objectContaining({ message: typed }),
  );
  desk.stop();
});

test('the launch window names the preset and where each value came from', () => {
  const sources = {
    mode: 'preset feature (user)',
    harness: 'run.default',
    model: null,
    effort: null,
  };
  const suggestion = { kind: 'plan', mode: 'fork', harness: 'claude-code', sources } as Suggestion;
  const form = { ...emptyForm(), name: 'csv', preset: 'feature' };
  expect(summaryLine(form, suggestion)).toBe('csv · preset feature · plan · fork · claude-code');
  expect(sourcesLine(suggestion)).toBe('mode: preset feature (user) · harness: run.default');
});

test('a preset that cannot be launched leaves Enter to the action of its name', () => {
  const { made } = palette(null, { canCompact: true });
  for (const [text, action] of [
    ['vim', 'action:gui-vim'],
    ['/vim', 'action:gui-vim'],
    ['gui', 'action:gui-vim'],
    ['compact keep the plan', 'typed:session-compact'],
  ] as const) {
    made.reset(text);
    expect(made.selected.value?.key, text).toBe(action);
  }
  made.stop();
});

test('a preset that only starts like a harness command leaves it Enter', async () => {
  const listed = { ...LISTED, presets: [row('review-deep')], problems: [] };
  const found = await suggest('/review', {
    commands: COMMANDS,
    host: host({ launchTypes: () => [] }),
    agents: [],
    presets: presetsOf(listed, COMMANDS, true),
    harness: { name: 'Claude Code', commands: async () => [{ name: 'review', description: '' }] },
  });
  expect(found?.rows.map((each) => each.label)).toEqual(['/review', '/review-deep']);
});

test('a palette closed before a refusal gives the line back; an edited one stays open', async () => {
  const refused = palette('No fork now');
  refused.made.reset('/feature add CSV');
  refused.made.key({ key: 'Enter', preventDefault: () => {} });
  refused.made.reset('');
  await new Promise((done) => setTimeout(done));
  expect(refused.kept).toEqual([['s1', '/feature add CSV', 'No fork now']]);
  refused.made.stop();

  const launched = palette();
  launched.made.reset('/feature add CSV');
  launched.made.key({ key: 'Enter', preventDefault: () => {} });
  launched.made.state.text = '/gui:vim';
  await new Promise((done) => setTimeout(done));
  expect(launched.closed).toEqual([]);
  launched.made.stop();
});

test('a refused line goes back to an empty field, else to the drafts', async () => {
  const chat = createChat();
  const target = { session: 's1', agent: null };
  chat.unsent.show(threadKey(target));
  await chat.unlaunched(target, '/feature add CSV', 'No fork now');
  expect(chat.field.text).toBe('/feature add CSV');
  await chat.unlaunched(target, '/feature dark theme', 'No fork now');
  expect(chat.field.text).toBe('/feature add CSV');
  expect(chat.drafts.stacks[threadKey(target)]?.map((draft) => draft.text)).toEqual([
    '/feature dark theme',
  ]);
});

function field(over: { answer?: string | null; read?: boolean } = {}) {
  const ui = { text: '/feature add CSV', images: [] as unknown[] };
  const said: (string | null)[] = [];
  const launched: string[] = [];
  const messages: (string | undefined)[] = [];
  const dropped: string[] = [];
  let key = 'main';
  const send = createPresetSend({
    presets: () => ({
      list: presets,
      ready: async () => over.read ?? true,
      launch: async (name, mission, message) => {
        launched.push(`${name} ${mission}`);
        messages.push(message);
        return over.answer ?? null;
      },
    }),
    field: ui,
    key: () => key,
    launched: (_, text) => void dropped.push(text),
    say: (why) => void said.push(why),
  });
  const call = { name: 'feature', mission: 'add CSV' };
  return { ui, said, launched, messages, dropped, send, call, move: () => (key = 'other') };
}

test('the field launches once, and drops the text only when launched', async () => {
  const done = field();
  await Promise.all([done.send.launch(done.call, 'main'), done.send.launch(done.call, 'main')]);
  expect(done.launched).toEqual(['feature add CSV']);
  expect(done.dropped).toEqual(['/feature add CSV']);
  expect(done.messages).toEqual(['/feature add CSV']);

  const refused = field({ answer: 'No fork now' });
  await refused.send.launch(refused.call, 'main');
  expect(refused.dropped).toEqual([]);
  expect(refused.said.at(-1)).toBe('No fork now');

  const pictured = field();
  pictured.ui.images.push({});
  await pictured.send.launch(pictured.call, 'main');
  expect(pictured.launched).toEqual([]);
  expect(pictured.said.at(-1)).toContain('takes no image');

  expect(done.send.launches('/feature again')).toBe(true);
  expect(done.send.launches('/vim')).toBe(false);
  expect(done.send.launches('about /feature')).toBe(false);
});

test('a line waits for the presets to be read, and stays when they cannot be', async () => {
  const none = async () => false;
  const read = field();
  expect(await read.send.ready(read.ui.text, 'main', none)).toBe(true);

  const unread = field({ read: false });
  expect(await unread.send.ready(unread.ui.text, 'main', none)).toBe(false);
  expect(unread.said.at(-1)).toContain('could not be read');
  expect(await unread.send.ready('/usage', 'main', async () => true)).toBe(true);

  const moved = field();
  const waiting = moved.send.ready(moved.ui.text, 'main', none);
  moved.move();
  expect(await waiting).toBe(false);
});

test('ready waits for the read in flight and tries a failed one once more', async () => {
  let reads = 0;
  const client = {
    request: async () => {
      if (++reads === 1) throw new Error('boom');
      return LISTED;
    },
    on: () => () => {},
  } as unknown as Client;
  const store = createPresets();
  store.attach(client);
  void store.load('shop');
  expect(await store.ready()).toBe(true);
  expect(reads).toBe(2);
});

test('an unanswered launch says the agent may exist', async () => {
  const fails = (error: Error) =>
    launchPreset(
      { request: () => Promise.reject(error) },
      { show: () => {} },
      's1',
      'feature',
      'x',
    );
  for (const error of [
    new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed'),
    new ProtocolError(ERROR_CODES.INTERNAL_ERROR, 'agent.create timed out after 30000 ms'),
  ]) {
    expect(await fails(error)).toContain('may have been launched');
  }
  expect(await fails(new Error('No fork now'))).toBe('No fork now');
});

test('a launch says the warnings of its preset', async () => {
  const request = vi.fn().mockResolvedValue({
    agent: { name: 'add-export' },
    warnings: ['Preset feature, text: replaced'],
  });
  const show = vi.fn();
  await launchPreset({ request }, { show }, 'cart', 'feature', 'add export');
  expect(show).toHaveBeenCalledWith(
    'add-export launched. Preset feature, text: replaced',
    expect.any(Number),
  );
});
