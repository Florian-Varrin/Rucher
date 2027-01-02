import { createClient, handshake, memoryTransportPair, type RoomView } from '@rucher/protocol';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createChat } from '../src/chat/store.ts';
import JobsPanel from '../src/desk/JobsPanel.vue';
import { commandState } from '../src/desk/room.ts';
import { createDesk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { treeOf } from '../src/tree/tree.ts';

afterEach(() => void vi.useRealTimers());

async function opened() {
  let emit!: (room: RoomView) => void;
  const desk = createDesk({
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      emit = (room) =>
        server.send(
          `${JSON.stringify({ jsonrpc: '2.0', method: 'room.changed', params: { room } })}\n`,
        );
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  });
  await desk.start();
  const render = () => {
    const session = treeOf(desk.state)
      .flatMap((workspace) => workspace.sessions)
      .find((item) => item.name === 'cache')!;
    return renderToString(createSSRApp(JobsPanel, { desk, chat: createChat(), session }));
  };
  return { desk, render, emit };
}

const copyOfRoom = (desk: Awaited<ReturnType<typeof opened>>['desk']) =>
  JSON.parse(JSON.stringify(desk.state.snapshot!.room)) as RoomView;

function commandIn(html: string, id: string) {
  const at = html.indexOf(`data-testid="command-${id}"`);
  const apart = html.indexOf('data-testid="commands"');
  if (at < 0) return 'nowhere';
  return apart >= 0 && at > apart ? 'apart' : 'under';
}

test('the panel says words, no points, and shows a command under its agent', async () => {
  const { desk, render } = await opened();
  const [running, other] = desk.state.snapshot!.room!.commands;
  desk.state.snapshot!.room!.agents[0]!.heavy = { word: 'very heavy', reason: 'more memory use' };
  const html = await render();
  desk.stop();
  expect(html).not.toMatch(/data-testid="(room|points-redis-client)"|Computer|40%|1 point/);
  expect(html).toMatch(/data-testid="heavy-redis-client"[^>]*>very heavy</);
  expect(html).toContain('title="more memory use"');
  expect(html).toMatch(/aria-label="Agent redis-client,[^"]*very heavy: more memory use/);
  const row = html.slice(html.indexOf('data-testid="agent-redis-client"'));
  expect(row.slice(0, row.indexOf('</li>'))).toContain(`data-testid="command-${running!.id}"`);
  expect(html).toMatch(/>running, \d/);
  expect(html).not.toContain(`data-testid="command-${other!.id}"`);
  expect(html).not.toContain('data-testid="commands"');
});

test('what waits for room says the sentence of the server, under its agent', async () => {
  const { desk, render, emit } = await opened();
  const room = copyOfRoom(desk);
  const { id } = room.agents[0]!;
  const agent = desk.state.snapshot!.workspaces[0]!.sessions[0]!.agents.find(
    (one) => one.id === id,
  )!;
  Object.assign(agent, { waitingForRoom: { since: '2026-01-01T13:36:00Z' }, doing: 'NOT SAID' });
  const text = 'Waiting for room: 2 heavy agents are running.';
  emit({ ...room, agents: [], waits: [{ id, points: 4, heavy: { word: 'heavy' }, text }] });
  await vi.waitFor(() => expect(desk.state.snapshot!.room!.agents).toEqual([]));
  const html = await render();
  desk.stop();
  expect(html).toMatch(new RegExp(`data-testid="wait-redis-client"[^>]*>${text}<`));
  expect(html).toMatch(/data-testid="heavy-redis-client"[^>]*>heavy</);
  expect(html).not.toMatch(/>NOT SAID</);
  expect(commandIn(html, room.commands[0]!.id)).toBe('under');
});

test('a paused agent keeps its row, with no word added', async () => {
  const { desk, render, emit } = await opened();
  const room = copyOfRoom(desk);
  const { id } = room.agents[0]!;
  const agent = desk.state.snapshot!.workspaces[0]!.sessions[0]!.agents.find(
    (one) => one.id === id,
  )!;
  Object.assign(agent, { state: 'paused', stopped: { cause: 'on request', since: '' } });
  const text = 'Waiting for room: 2 heavy agents are running.';
  emit({ ...room, agents: [], waits: [{ id, points: 4, heavy: { word: 'heavy' }, text }] });
  await vi.waitFor(() => expect(desk.state.snapshot!.room!.agents).toEqual([]));
  const html = await render();
  desk.stop();
  expect(html).not.toContain('data-testid="heavy-redis-client"');
  expect(html).not.toMatch(/aria-label="Agent redis-client,[^"]*heavy(?! agents)/);
  expect(html).toMatch(/data-testid="agent-what"[^>]*>paused</);
});

test('a command with no row of its own is listed apart', async () => {
  const { desk, render } = await opened();
  const room = desk.state.snapshot!.room!;
  const [running] = room.commands;
  const sentence = 'Waiting for room: another heavy command is running.';
  room.commands = [
    { ...running!, id: 'main', agent: null, state: 'waiting', wait: sentence },
    { ...running!, id: 'commit', check: 'commit', whose: 'check before the commit' },
    { ...running!, id: 'closed', agent: { id: 999, name: 'gone' } },
    { ...running!, id: 'own', check: 'apply' },
  ];
  const html = await render();
  desk.stop();
  expect(['main', 'commit', 'closed', 'own'].map((id) => commandIn(html, id))).toEqual([
    'apart',
    'apart',
    'apart',
    'under',
  ]);
  expect(html).toContain(sentence);
  expect(html.match(/(?<=data-testid="command-whose"[^>]*>)[^<]*/g)).toEqual([
    'redis-client',
    'check before the commit',
    'redis-client',
  ]);
});

test('what a command hides shows as escapes, in its row, its tooltip and its name', async () => {
  const { desk, render } = await opened();
  desk.state.snapshot!.room!.commands[0]!.command = 'pnpm \u202Etset\u200B';
  const html = await render();
  desk.stop();
  expect(html.split('pnpm \\u202etset\\u200b')).toHaveLength(4);
  expect(html).not.toMatch(/[\u202E\u200B]/);
});

test('a server that follows no points shows no command', async () => {
  const { desk, render } = await opened();
  delete desk.state.snapshot!.room;
  const html = await render();
  desk.stop();
  expect(html).not.toContain('data-testid="command-');
});

test('a command says for how long from the first minute on', async () => {
  const { desk } = await opened();
  const command = desk.state.snapshot!.room!.commands[0]!;
  desk.stop();
  const after = (minutes: number) =>
    commandState(command, Date.parse(command.since) + minutes * 60_000);
  expect(after(0.9)).toBe('running');
  expect(after(3)).toBe('running, 3 min');
  expect(after(65)).toBe('running, 1 h 5 min');
});

test('the mock plays the room through its states', async () => {
  vi.useFakeTimers();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1, { liveJob: true });
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const seen: string[] = [];
  rpc.on('room.changed', ({ room }) => seen.push(room.text));
  await vi.advanceTimersByTimeAsync(500);
  expect(seen).toEqual([
    '30% reserved, 50% free, 20% held back · reduced, other programs are busy',
    '40% reserved, 60% free',
  ]);
});
