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

test('the panel shows the room, the points of an agent and every heavy command', async () => {
  const { desk, render } = await opened();
  const html = await render();
  desk.stop();
  expect(html).toContain('70% reserved, 10% free, 20% held back · reduced, it got hot');
  expect(html).toMatch(/data-testid="points-redis-client" title="10% reserved"[^>]*>1 point</);
  expect(html).toContain('redis-client · heavy · 40% · running');
  expect(html).toContain(
    'docs · the session · 20% · Waiting for room: another heavy command is running.',
  );
});

test('a change of the room shows without a new snapshot, a stopped agent keeping its command', async () => {
  const { desk, render, emit } = await opened();
  const room = JSON.parse(JSON.stringify(desk.state.snapshot!.room)) as RoomView;
  const { id } = room.agents[0]!;
  emit({
    ...room,
    agents: [],
    waits: [{ id, points: 2, reason: 'NOT CALM', text: 'needs 2 points: NOT CALM' }],
  });
  await vi.waitFor(() => expect(desk.state.snapshot!.room!.agents).toEqual([]));
  const html = await render();
  desk.stop();
  expect(html).not.toContain('data-testid="points-');
  expect(html).toMatch(/data-testid="wait-redis-client"[^>]*>needs 2 points: NOT CALM</);
  expect(html).toContain('redis-client · heavy · 40% · running');
});

test('what a command hides shows as escapes, in its row and its tooltip', async () => {
  const { desk, render } = await opened();
  desk.state.snapshot!.room!.commands[0]!.command = 'pnpm \u202Etset\u200B';
  const html = await render();
  desk.stop();
  expect(html.split('pnpm \\u202etset\\u200b')).toHaveLength(3);
  expect(html).not.toMatch(/[\u202E\u200B]/);
});

test('a server that follows no points shows no room', async () => {
  const { desk, render } = await opened();
  delete desk.state.snapshot!.room;
  const html = await render();
  desk.stop();
  expect(html).not.toContain('data-testid="room"');
});

test('a command says for how long from the first minute on', async () => {
  const { desk } = await opened();
  const command = desk.state.snapshot!.room!.commands[0]!;
  desk.stop();
  const after = (minutes: number) =>
    commandState(command, command.session.id, Date.parse(command.since) + minutes * 60_000);
  expect(after(0.9)).toBe('redis-client · heavy · 40% · running');
  expect(after(3)).toBe('redis-client · heavy · 40% · running · 3 min');
  expect(after(65)).toBe('redis-client · heavy · 40% · running · 1 h 5 min');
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
