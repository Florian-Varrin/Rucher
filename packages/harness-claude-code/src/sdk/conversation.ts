import { readFile, stat } from 'node:fs/promises';
import {
  type HistoryMessage,
  type HistoryRecord,
  historyEntries,
  olderSegments,
  transcriptRecord,
  withTranscriptEvents,
} from './history.ts';

const CACHED_TRANSCRIPTS = 8;

interface Cached {
  size: number;
  mtimeMs: number;
  boundary: string | null;
  older: HistoryMessage[];
  entries: HistoryMessage[];
}

function parse(lines: string[]): HistoryRecord[] {
  return lines.flatMap((line) => {
    try {
      return transcriptRecord(JSON.parse(line) as unknown) ?? [];
    } catch {
      return [];
    }
  });
}

function lastBoundary(lines: string[]): { index: number; uuid: string } | null {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index]!.includes('compact_boundary')) continue;
    const [record] = parse([lines[index]!]);
    if (record?.subtype === 'compact_boundary') return { index, uuid: record.uuid };
  }
  return null;
}

// Every entry of a conversation across its compactions. The SDK reader serves the part after the
// last compaction; the older part never changes until the next one, so it is kept.
export class ConversationCache {
  private readonly cached = new Map<string, Cached>();

  async entries(
    path: string | undefined,
    sdkRecords: () => Promise<HistoryRecord[]>,
  ): Promise<HistoryMessage[]> {
    if (path === undefined) return historyEntries(await sdkRecords());
    const { size, mtimeMs } = await stat(path);
    const hit = this.cached.get(path);
    if (hit?.size === size && hit.mtimeMs === mtimeMs) {
      this.cached.delete(path);
      this.cached.set(path, hit);
      return hit.entries;
    }
    const lines = (await readFile(path, 'utf8')).split('\n');
    const boundary = lastBoundary(lines);
    const tail = parse(lines.slice(boundary?.index ?? 0));
    // The SDK's records carry no time: the transcript's do.
    const stamps = new Map(
      tail.map((record) => [record.sourceUuid ?? record.uuid, record.timestamp]),
    );
    const sdk = (await sdkRecords()).map((record) => {
      const timestamp = stamps.get(record.uuid);
      return timestamp ? { ...record, timestamp } : record;
    });
    const records = withTranscriptEvents(sdk, tail);
    const uuid = boundary?.uuid ?? null;
    const older =
      hit?.boundary === uuid && hit
        ? hit.older
        : boundary
          ? historyEntries(olderSegments(parse(lines.slice(0, boundary.index + 1))))
          : [];
    const current = historyEntries(records, tail);
    // A compaction that preserves messages leaves them in the SDK part as well.
    const known = new Set(current.map((entry) => entry.id));
    const entries = [...older.filter((entry) => !known.has(entry.id)), ...current];
    this.cached.delete(path);
    this.cached.set(path, { size, mtimeMs, boundary: uuid, older, entries });
    if (this.cached.size > CACHED_TRANSCRIPTS) this.cached.delete(this.cached.keys().next().value!);
    return entries;
  }
}
