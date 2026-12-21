import { expect, test } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import base from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import type { HarnessCapabilities } from '@rucher/protocol';
import { capabilitiesOf } from '../src/chat/activity.ts';
import { imageProblem, imageUrl, mergeImages, toChatImages } from '../src/chat/images.ts';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';

const MB = 1024 * 1024;
const png = { type: 'image/png', size: 1000 };

test('an image joins the pending ones within the type, count and size limits', () => {
  expect(imageProblem([], png)).toBeNull();
  expect(imageProblem([], { type: 'image/bmp', size: 10 })).toMatch(/png, jpeg, gif or webp/);
  expect(imageProblem([], { type: '', size: 10 })).toMatch(/unknown/);
  expect(imageProblem([], { type: 'image/png', size: 5 * MB })).toBeNull();
  expect(imageProblem([], { type: 'image/png', size: 5 * MB + 1 })).toMatch(/5 MB/);
  expect(imageProblem(Array(5).fill({ bytes: 1 }), png)).toMatch(/At most 5/);
  expect(
    imageProblem([{ bytes: 5 * MB }, { bytes: 4 * MB }], { type: 'image/png', size: 2 * MB }),
  ).toMatch(/10 MB in all/);
  expect(
    imageProblem([{ bytes: 5 * MB }, { bytes: 4 * MB }], { type: 'image/png', size: MB }),
  ).toBeNull();
});

test('a failed send gets its images back first, then those pasted meanwhile within the limits', () => {
  const image = (id: string, bytes: number) => ({
    id,
    mediaType: 'image/png' as const,
    data: 'QUJD',
    bytes,
  });
  const restored = [image('a', 4 * MB), image('b', 4 * MB)];
  const { kept, dropped } = mergeImages(restored, [image('c', MB), image('d', 2 * MB)]);
  expect(kept.map((i) => i.id)).toEqual(['a', 'b', 'c']);
  expect(dropped).toBe(1);
  const many = Array.from({ length: 4 }, (_, n) => image(`r${n}`, 1));
  const merged = mergeImages(many, [image('x', 1), image('y', 1)]);
  expect(merged.kept).toHaveLength(5);
  expect(merged.dropped).toBe(1);
});

test('pending images go out as protocol images and show as data urls', () => {
  const pending = [{ id: 'image-1', mediaType: 'image/png' as const, data: 'QUJD', bytes: 3 }];
  expect(toChatImages(pending)).toEqual([{ mediaType: 'image/png', data: 'QUJD' }]);
  expect(imageUrl(pending[0]!)).toBe('data:image/png;base64,QUJD');
});

test('chat.send carries the images and the local line keeps them', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const chat = createChat();
  const desk = createDesk(
    {
      id: 'web',
      connect: () => Promise.resolve(client),
      startServer: () => Promise.resolve(),
      notify: () => {},
      editText: () => Promise.resolve(null),
    },
    { attach: chat.attach },
  );
  await desk.start();
  const session = desk.state.selected!.session;
  const main = { session, agent: null };
  const images = [{ mediaType: 'image/png' as const, data: 'QUJD' }];
  await chat.send(main, { to: 'main' }, '', { working: [] }, images);
  const item = chat
    .thread(main)
    .items.find((each) => each.kind === 'message' && each.role === 'user');
  expect(item).toMatchObject({ text: '', images });
  desk.stop();
});

test('a waiting agent takes what its own harness declares', () => {
  const capabilities = (images: boolean) => ({
    ...(base.response.result.harnesses[0]!.capabilities as HarnessCapabilities),
    images,
  });
  const snapshot = {
    runners: [],
    harnesses: [
      { id: 'claude-code' as const, capabilities: capabilities(true) },
      { id: 'grok-build' as const, capabilities: capabilities(false) },
    ],
    workspaces: [
      {
        sessions: [
          {
            id: 's',
            harness: 'claude-code',
            agents: [
              { name: 'cache', harness: 'claude-code' },
              { name: 'other', harness: 'grok-build' },
              { name: 'unknown', harness: 'elsewhere' },
            ],
          },
        ],
      },
    ],
  };
  expect(capabilitiesOf({ snapshot }, 's', null)?.images).toBe(true);
  expect(capabilitiesOf({ snapshot }, 's', 'cache')?.images).toBe(true);
  expect(capabilitiesOf({ snapshot }, 's', 'other')?.images).toBe(false);
  expect(capabilitiesOf({ snapshot }, 's', 'unknown')).toBeUndefined();
  expect(capabilitiesOf({ snapshot: null }, 's', 'cache')).toBeUndefined();
});
