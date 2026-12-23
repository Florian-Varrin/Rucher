import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { CompactionRecord, TranscriptUsage } from '@rucher/core';

const TAIL_BYTES = 512 * 1024;
const CHUNK_BYTES = 1024 * 1024;

interface Usage {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parsed(line: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(line) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function assistantUsage(line: string): { id: string; usage: Usage } | undefined {
  const record = parsed(line);
  if (record?.type !== 'assistant') return undefined;
  const message = record.message as Record<string, unknown> | undefined;
  const usage = message?.usage as Record<string, unknown> | undefined;
  if (!usage) return undefined;
  const id =
    typeof message?.id === 'string'
      ? message.id
      : typeof record.uuid === 'string'
        ? record.uuid
        : '';
  return {
    id,
    usage: {
      input: count(usage.input_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      cacheCreation: count(usage.cache_creation_input_tokens),
      output: count(usage.output_tokens),
    },
  };
}

const contextOf = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheCreation;

// A subagent transcript can hold tens of megabytes: it is read by chunks, never whole.
function* fileLines(path: string): Generator<string> {
  const descriptor = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    let rest = Buffer.alloc(0);
    for (;;) {
      const read = readSync(descriptor, buffer, 0, CHUNK_BYTES, null);
      if (read === 0) break;
      let data = Buffer.concat([rest, buffer.subarray(0, read)]);
      let newline = data.indexOf(10);
      while (newline !== -1) {
        yield data.subarray(0, newline).toString('utf8');
        data = data.subarray(newline + 1);
        newline = data.indexOf(10);
      }
      rest = Buffer.from(data);
    }
    if (rest.length) yield rest.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

// Claude Code writes one line per content block of a message, each repeating the message's usage,
// so a message counts once.
export function claudeTranscriptUsage(path: string): TranscriptUsage | undefined {
  const seen = new Set<string>();
  const total: TranscriptUsage = {
    turns: 0,
    input: 0,
    cacheRead: 0,
    cacheCreation: 0,
    output: 0,
    firstContext: 0,
    lastContext: 0,
  };
  try {
    for (const line of fileLines(path)) {
      const found = assistantUsage(line);
      if (!found) continue;
      if (found.id) {
        if (seen.has(found.id)) continue;
        seen.add(found.id);
      }
      total.turns += 1;
      total.input += found.usage.input;
      total.cacheRead += found.usage.cacheRead;
      total.cacheCreation += found.usage.cacheCreation;
      total.output += found.usage.output;
      if (total.turns === 1) total.firstContext = contextOf(found.usage);
      total.lastContext = contextOf(found.usage);
    }
  } catch {
    return undefined;
  }
  return total.turns ? total : undefined;
}

// Only the agent's own boundaries count: a transcript may carry copied ones.
function compactionRow(line: string, agentId: string): CompactionRecord | undefined {
  if (!line.includes('compact_boundary')) return undefined;
  const record = parsed(line);
  if (record?.type !== 'system' || record.subtype !== 'compact_boundary') return undefined;
  if (record.agentId !== agentId || typeof record.uuid !== 'string') return undefined;
  const metadata = (record.compactMetadata ?? {}) as Record<string, unknown>;
  const { trigger, preTokens, postTokens } = metadata;
  return {
    uuid: record.uuid,
    ...(trigger === 'manual' || trigger === 'auto' ? { trigger } : {}),
    ...(typeof preTokens === 'number' ? { preTokens } : {}),
    ...(typeof postTokens === 'number' ? { postTokens } : {}),
  };
}

function tailLines(path: string): string[] {
  const descriptor = openSync(path, 'r');
  try {
    const size = fstatSync(descriptor).size;
    const length = Math.min(TAIL_BYTES, size);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, size - length);
    // Most tails hold no boundary: they are not decoded.
    return buffer.includes('compact_boundary') ? buffer.toString('utf8').split('\n') : [];
  } finally {
    closeSync(descriptor);
  }
}

export function claudeCompactions(
  path: string,
  agentId: string,
  read: 'tail' | 'whole',
): CompactionRecord[] {
  const found: CompactionRecord[] = [];
  try {
    for (const line of read === 'tail' ? tailLines(path) : fileLines(path)) {
      const compaction = compactionRow(line, agentId);
      if (compaction) found.push(compaction);
    }
  } catch {
    return [];
  }
  return found;
}

// Only the tail is read: a main transcript can hold megabytes.
export function claudeLastContext(path: string): number | undefined {
  let descriptor: number;
  try {
    descriptor = openSync(path, 'r');
  } catch {
    return undefined;
  }
  try {
    const size = fstatSync(descriptor).size;
    const length = Math.min(TAIL_BYTES, size);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index] ?? '';
      const found = assistantUsage(line);
      if (found) return contextOf(found.usage);
      // What came before a compaction is no longer in the context.
      const record = line.includes('compact_boundary') ? parsed(line) : undefined;
      if (record?.type === 'system' && record.subtype === 'compact_boundary') {
        const metadata = record.compactMetadata as { postTokens?: unknown } | undefined;
        return typeof metadata?.postTokens === 'number' ? metadata.postTokens : undefined;
      }
    }
    return undefined;
  } finally {
    closeSync(descriptor);
  }
}
