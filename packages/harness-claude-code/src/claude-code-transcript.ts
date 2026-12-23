import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { TranscriptChunk, TranscriptSlice } from '@rucher/core';
import { imageMarks } from '@rucher/protocol';

const MESSAGE_MAX_CHARACTERS = 8 * 1024;
const CHUNK_MAX_CHARACTERS = 16 * 1024;
const SKIP_BLOCK_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

// Text the harness injects into the conversation, not what the human or the model wrote.
export const INJECTED_BLOCK =
  /<(system-reminder|task-notification|agent-message|local-command-[a-z]+|command-[a-z]+|bash-[a-z]+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;

function clean(text: string): string {
  const stripped = text.replace(INJECTED_BLOCK, '').trim();
  return stripped.length > MESSAGE_MAX_CHARACTERS
    ? stripped.slice(0, MESSAGE_MAX_CHARACTERS)
    : stripped;
}

function textBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((block: unknown) => {
      if (!block || typeof block !== 'object') return [];
      const { type, text } = block as Record<string, unknown>;
      return type === 'text' && typeof text === 'string' ? [text] : [];
    })
    .join('\n');
}

function isImage(block: unknown): boolean {
  return (
    !!block && typeof block === 'object' && (block as Record<string, unknown>).type === 'image'
  );
}

const IMAGE_LABEL = /^\[Image #(\d+)\]$/;

// The label in front of an image is added when the message is sent, not written by the human.
export function withoutImageLabels(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.filter(
    (block: unknown, at) => !isImage(content[at + 1]) || !IMAGE_LABEL.test(textBlocks([block])),
  );
}

// Each image's label number, in order; undefined for one without a label.
function labelNumbers(content: unknown[]): (number | undefined)[] {
  return content.flatMap((block, at) => {
    if (!isImage(block)) return [];
    const label = IMAGE_LABEL.exec(textBlocks([content[at - 1]]));
    return [label ? Number(label[1]) : undefined];
  });
}

// How many images the text has no mark for.
export function unmarkedImages(content: unknown, text: string): number {
  if (!Array.isArray(content)) return 0;
  const labels = labelNumbers(content);
  const numbers = labels.every((number) => number !== undefined) ? labels : labels.length;
  return labels.length - imageMarks(text, numbers).length;
}

function imageMarkers(content: unknown, role: string, text: string): string[] {
  return role === 'user' ? Array<string>(unmarkedImages(content, text)).fill('[image]') : [];
}

function lastImageIn(line: string): number {
  let record: Record<string, unknown>;
  try {
    record = (JSON.parse(line) ?? {}) as Record<string, unknown>;
  } catch {
    return 0;
  }
  if (record.isSidechain === true) return 0;
  const content =
    record.type === 'user'
      ? (record.message as Record<string, unknown> | undefined)?.content
      : (record.attachment as Record<string, unknown> | undefined)?.prompt;
  if (!Array.isArray(content) || !content.some(isImage)) return 0;
  const numbers = labelNumbers(content).filter((number) => number !== undefined);
  // Pasted in a terminal, an image has no label: its mark is in the text.
  if (numbers.length === 0) {
    for (const mark of textBlocks(content).matchAll(/\[Image #(\d+)\]/g)) {
      numbers.push(Number(mark[1]));
    }
  }
  return Math.max(0, ...numbers);
}

// By path: how far the transcript was read, and the highest image number up to there.
const lastImages = new Map<string, { offset: number; last: number }>();

// Compactions included: the file keeps what came before them. Only what was added is read again.
export function lastImageNumber(path: string): number {
  const descriptor = openSync(path, 'r');
  try {
    const size = fstatSync(descriptor).size;
    let { offset, last } = lastImages.get(path) ?? { offset: 0, last: 0 };
    if (size < offset) [offset, last] = [0, 0];
    if (size > offset) {
      const buffer = Buffer.alloc(size - offset);
      readSync(descriptor, buffer, 0, buffer.length, offset);
      const end = buffer.lastIndexOf(NEWLINE) + 1;
      for (let start = 0; start < end;) {
        const next = buffer.indexOf(NEWLINE, start);
        const line = buffer.subarray(start, next);
        if (line.includes('"image"')) last = Math.max(last, lastImageIn(line.toString('utf8')));
        start = next + 1;
      }
      lastImages.set(path, { offset: offset + end, last });
    }
    return last;
  } finally {
    closeSync(descriptor);
  }
}

interface Message {
  role: 'user' | 'assistant';
  at: string | null;
  text: string;
}

// Tool calls and their outputs, thinking and side chains are left out.
function message(line: string): Message | undefined {
  let record: Record<string, unknown>;
  try {
    const value = JSON.parse(line) as unknown;
    if (!value || typeof value !== 'object') return undefined;
    record = value as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const role = record.type;
  if (role !== 'user' && role !== 'assistant') return undefined;
  if (record.isMeta === true || record.isSidechain === true) return undefined;
  const content = (record.message as Record<string, unknown> | undefined)?.content;
  const written = clean(textBlocks(role === 'user' ? withoutImageLabels(content) : content));
  const text = [written, ...imageMarkers(content, role, written)].filter(Boolean).join('\n');
  if (!text) return undefined;
  return { role, at: typeof record.timestamp === 'string' ? record.timestamp : null, text };
}

// Skips one line too long to be worth reading; undefined when it is still being written.
function endOfLine(descriptor: number, from: number, size: number): number | undefined {
  const block = Buffer.alloc(SKIP_BLOCK_BYTES);
  for (let position = from; position < size; position += SKIP_BLOCK_BYTES) {
    const read = readSync(
      descriptor,
      block,
      0,
      Math.min(SKIP_BLOCK_BYTES, size - position),
      position,
    );
    const newline = block.subarray(0, read).indexOf(NEWLINE);
    if (newline !== -1) return position + newline + 1;
  }
  return undefined;
}

// Only whole lines are read, so a line being written is picked up by the next call.
export function readClaudeTranscript(
  path: string,
  fromOffset: number,
  maxBytes: number,
): TranscriptSlice {
  const descriptor = openSync(path, 'r');
  try {
    const size = fstatSync(descriptor).size;
    if (fromOffset >= size) return { chunks: [], nextOffset: fromOffset, size };
    const length = Math.min(maxBytes, size - fromOffset);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, fromOffset);
    const lastNewline = buffer.lastIndexOf(NEWLINE);
    if (lastNewline === -1) {
      const next = length < size - fromOffset ? endOfLine(descriptor, fromOffset, size) : undefined;
      return { chunks: [], nextOffset: next ?? fromOffset, size };
    }
    const chunks: TranscriptChunk[] = [];
    let current: TranscriptChunk | undefined;
    let start = 0;
    while (start <= lastNewline) {
      const end = buffer.indexOf(NEWLINE, start);
      const found = message(buffer.toString('utf8', start, end));
      // A full chunk starts another one, so a later assistant line is still indexed.
      const full = current !== undefined && current.text.length >= CHUNK_MAX_CHARACTERS;
      if (found && (found.role === 'user' || !current || full)) {
        current = { offset: fromOffset + start, at: found.at, text: found.text };
        chunks.push(current);
      } else if (found && current) {
        current.text = `${current.text}\n${found.text}`.slice(0, CHUNK_MAX_CHARACTERS);
      }
      start = end + 1;
    }
    return { chunks, nextOffset: fromOffset + lastNewline + 1, size };
  } finally {
    closeSync(descriptor);
  }
}
