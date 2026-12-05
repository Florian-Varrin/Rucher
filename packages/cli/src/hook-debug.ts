import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rucherPaths } from '@rucher/carnet';
import type { Io } from './io.ts';

export const HOOK_DEBUG_FILE = 'hook-debug.jsonl';

export interface HookDebugEntry {
  at: string;
  hook: string;
  session: string | null;
  // What reaches the model: additionalContext or a deny reason, not the JSON envelope.
  injected: string;
  bytes: number;
  tokens: number;
}

export function hookDebugPath(env: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, HOOK_DEBUG_FILE);
}

export function estimatedTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

function injectedText(output: string): string {
  const parts: string[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    try {
      const specific = (JSON.parse(line) as { hookSpecificOutput?: Record<string, unknown> })
        .hookSpecificOutput;
      const text = specific?.additionalContext ?? specific?.permissionDecisionReason;
      if (typeof text === 'string') parts.push(text);
    } catch {
      parts.push(line);
    }
  }
  return parts.join('\n');
}

function sessionOf(stdinText: string): string | null {
  try {
    const id = (JSON.parse(stdinText) as { session_id?: unknown }).session_id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

export function runHookCommand(
  hook: string,
  run: (stdinText: string, io: Io) => number,
  stdinText: string,
  io: Io,
): number {
  if (io.env.RUCHER_HOOK_DEBUG !== '1') return run(stdinText, io);
  let output = '';
  const code = run(stdinText, {
    ...io,
    stdout: (text) => {
      output += text;
      io.stdout(text);
    },
  });
  const injected = injectedText(output);
  const bytes = Buffer.byteLength(injected);
  const entry: HookDebugEntry = {
    at: new Date().toISOString(),
    hook,
    session: sessionOf(stdinText),
    injected,
    bytes,
    tokens: estimatedTokens(bytes),
  };
  try {
    const path = hookDebugPath(io.env);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(entry)}\n`);
  } catch {
    // A debug log must never break the hook itself.
  }
  return code;
}

export interface HookDebugRow {
  hook: string;
  calls: number;
  injecting: number;
  bytes: number;
  tokens: number;
}

export function hookDebugRows(entries: HookDebugEntry[]): HookDebugRow[] {
  const rows = new Map<string, HookDebugRow>();
  for (const entry of entries) {
    const row = rows.get(entry.hook) ?? {
      hook: entry.hook,
      calls: 0,
      injecting: 0,
      bytes: 0,
      tokens: 0,
    };
    row.calls += 1;
    if (entry.bytes) row.injecting += 1;
    row.bytes += entry.bytes;
    row.tokens += entry.tokens;
    rows.set(entry.hook, row);
  }
  return [...rows.values()].sort((a, b) => b.tokens - a.tokens || a.hook.localeCompare(b.hook));
}

export function readHookDebug(env: NodeJS.ProcessEnv, session?: string): HookDebugEntry[] {
  const path = hookDebugPath(env);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as HookDebugEntry)
    .filter((entry) => !session || entry.session?.startsWith(session));
}

export function renderHookDebug(rows: HookDebugRow[]): string {
  if (!rows.length) return 'No hook output recorded (set RUCHER_HOOK_DEBUG=1).\n';
  const header = ['hook', 'calls', 'injecting', 'bytes', '~tokens'];
  const total = rows.reduce(
    (sum, row) => ({
      hook: 'total',
      calls: sum.calls + row.calls,
      injecting: sum.injecting + row.injecting,
      bytes: sum.bytes + row.bytes,
      tokens: sum.tokens + row.tokens,
    }),
    { hook: 'total', calls: 0, injecting: 0, bytes: 0, tokens: 0 },
  );
  const cells = [...rows, total].map((row) => [
    row.hook,
    String(row.calls),
    String(row.injecting),
    String(row.bytes),
    String(row.tokens),
  ]);
  const widths = header.map((title, i) =>
    Math.max(title.length, ...cells.map((c) => c[i]!.length)),
  );
  const line = (values: string[]) =>
    values
      .map((value, i) => (i ? value.padStart(widths[i]!) : value.padEnd(widths[i]!)))
      .join('  ');
  return `${[line(header), ...cells.map(line)].join('\n')}\n`;
}
