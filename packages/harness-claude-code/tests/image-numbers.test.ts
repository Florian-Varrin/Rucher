import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { lastImageNumber, readClaudeTranscript } from '../src/claude-code-transcript.ts';

const image = { type: 'image', source: { type: 'base64', data: 'AA==' } };
const text = (value: string) => ({ type: 'text', text: value });
const pictured = (written: string, ...numbers: number[]) => [
  ...numbers.flatMap((number) => [text(`[Image #${number}]`), image]),
  text(written),
];
const user = (content: unknown, extra: object = {}) =>
  `${JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra })}\n`;

const transcript = (...lines: string[]) => {
  const path = join(mkdtempSync(join(tmpdir(), 'rucher-numbers-')), 'session.jsonl');
  writeFileSync(path, lines.join(''));
  return path;
};

test('the highest number of a conversation is read from its labels', () => {
  expect(lastImageNumber(transcript(user('typed [Image #9]')))).toBe(0);
  const path = transcript(
    user(pictured('[Image #1] [Image #2]', 1, 2)),
    // Numbers that restarted, as written before they went on.
    user(pictured('[Image #1]', 1)),
  );
  expect(lastImageNumber(path)).toBe(2);
  // Only what was added is read again: a command's images, then one read during a turn.
  appendFileSync(path, user(pictured('/shout [Image #3]', 3), { isMeta: true }));
  expect(lastImageNumber(path)).toBe(3);
  appendFileSync(
    path,
    `${JSON.stringify({ type: 'system', subtype: 'compact_boundary' })}\n${JSON.stringify({
      type: 'attachment',
      attachment: { type: 'queued_command', prompt: pictured('[Image #4]', 4) },
    })}\n`,
  );
  expect(lastImageNumber(path)).toBe(4);
  appendFileSync(path, '{"type":"user","message":{"content":[{"type":"image"');
  expect(lastImageNumber(path)).toBe(4);
});

test('an image pasted in a terminal counts by the mark in its text', () => {
  expect(lastImageNumber(transcript(user([text('[Image #6] look'), image])))).toBe(6);
  expect(lastImageNumber(transcript(user([text('look'), image])))).toBe(0);
  expect(lastImageNumber(transcript(user(pictured('[Image #9]', 2), { isSidechain: true })))).toBe(
    0,
  );
});

test('the index reads labels of any number, and lines for images no mark names', () => {
  const read = (content: unknown) =>
    readClaudeTranscript(transcript(user(content)), 0, 1 << 20).chunks[0]!.text;
  expect(read(pictured('see [Image #7] and [Image #8]', 7, 8))).toBe(
    'see [Image #7] and [Image #8]',
  );
  expect(read(pictured('see [Image #1]', 4))).toBe('see [Image #1]\n[image]');
  expect(read([image, text('see this')])).toBe('see this\n[image]');
});
