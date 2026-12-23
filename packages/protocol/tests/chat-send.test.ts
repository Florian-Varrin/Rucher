import { expect, test } from 'vite-plus/test';
import { CHAT_IMAGES_MAX, CHAT_IMAGE_MAX_BYTES, ChatSendParamsSchema } from '../src/index.ts';

const base = { session: 's1', target: { to: 'main' as const } };
const png = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };

test('text alone, or images alone, is a message', () => {
  expect(ChatSendParamsSchema.safeParse({ ...base, text: 'hi' }).success).toBe(true);
  expect(ChatSendParamsSchema.safeParse({ ...base, text: '', images: [png] }).success).toBe(true);
  expect(ChatSendParamsSchema.safeParse({ ...base, text: '' }).success).toBe(false);
  expect(ChatSendParamsSchema.safeParse({ ...base, text: '', images: [] }).success).toBe(false);
});

test('a message queues unless it says to steer', () => {
  expect(ChatSendParamsSchema.parse({ ...base, text: 'hi' }).mode).toBe('queue');
  expect(ChatSendParamsSchema.parse({ ...base, text: 'hi', mode: 'steer' }).mode).toBe('steer');
});

test('images are png, jpeg, gif or webp, at most 5 of 5 MB', () => {
  const parse = (images: unknown[]) =>
    ChatSendParamsSchema.safeParse({ ...base, text: 'x', images }).success;
  expect(parse([{ ...png, mediaType: 'image/svg+xml' }])).toBe(false);
  expect(parse([{ ...png, data: 'not base64!' }])).toBe(false);
  expect(parse(Array.from({ length: CHAT_IMAGES_MAX }, () => png))).toBe(true);
  expect(parse(Array.from({ length: CHAT_IMAGES_MAX + 1 }, () => png))).toBe(false);
  const big = 'A'.repeat(Math.ceil(((CHAT_IMAGE_MAX_BYTES + 3) * 4) / 3));
  expect(parse([{ ...png, data: big }])).toBe(false);
  expect(parse([{ ...png, data: 'A'.repeat(1024) }])).toBe(true);
});

test('the images together are at most 10 MB', () => {
  const four = 'A'.repeat(Math.ceil((4 * 1024 * 1024 * 4) / 3));
  const parse = (count: number) =>
    ChatSendParamsSchema.safeParse({
      ...base,
      text: 'x',
      images: Array.from({ length: count }, () => ({ ...png, data: four })),
    }).success;
  expect(parse(2)).toBe(true);
  expect(parse(3)).toBe(false);
});
