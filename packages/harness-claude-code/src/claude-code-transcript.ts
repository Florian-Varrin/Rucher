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

const IMAGE_LABEL = /^\[Image #\d+\]$/;

// The label in front of an image is added when the message is sent, not written by the human.
export function withoutImageLabels(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.filter(
    (block: unknown, at) => !isImage(content[at + 1]) || !IMAGE_LABEL.test(textBlocks([block])),
  );
}

function imageMarkers(content: unknown, role: string, text: string): string[] {
  if (role !== 'user' || !Array.isArray(content)) return [];
  const images = content.filter(isImage).length;
  return Array<string>(images - imageMarks(text, images).length).fill('[image]');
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
