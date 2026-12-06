import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Carnet } from '../carnet.ts';
import { rucherPaths } from '../paths.ts';
import { EMOJI, kindTag } from './model.ts';
import type { StatusLine, StatusView } from './view.ts';

export const STATUS_LINE_LABEL = 'rucher';

const TURN_LABELS = {
  working: '⚙️ working',
  waiting: '⏸ waiting on you',
  failed: '⚠ turn failed',
} as const;

function counts(lines: readonly StatusLine[]): string {
  const byEmoji = new Map<string, number>();
  for (const line of lines) byEmoji.set(line.emoji, (byEmoji.get(line.emoji) ?? 0) + 1);
  return [...byEmoji].map(([emoji, count]) => `${emoji}${count}`).join(' ');
}

// One line for Claude Code: what the main agent does, the next thing waiting on the human, then counts.
// Bare, since Claude Code already names the plugin before a mod's line.
export function renderStatusLine(view: StatusView, lag: string | null = null): string {
  if (lag) return lag;
  const parts: string[] = [];
  if (view.turn) parts.push(TURN_LABELS[view.turn]);
  const [next] = view.waiting;
  if (next) {
    const action = next.action ? ` ${next.action}` : '';
    parts.push(`next: ${next.emoji} ${kindTag(next.tag.abbr)} ${next.name}${action}`);
    parts.push(counts(view.waiting));
  }
  if (view.running.length > 0) parts.push(`${EMOJI.running}${view.running.length}`);
  if (view.blocked.length > 0) parts.push(`⛓${view.blocked.length}`);
  return parts.join(' · ');
}

export function labelStatusLine(line: string): string {
  return line ? `${STATUS_LINE_LABEL} · ${line}` : '';
}

export function statusLinePath(sessionId: string, env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, 'status', `${sessionId}.txt`);
}

export interface StatusLineOptions {
  env?: NodeJS.ProcessEnv | undefined;
  lag?: string | null | undefined;
}

// Claude Code reads this file on every refresh, so it is written once per change instead of
// computed by a process per refresh.
export function writeStatusLine(
  carnet: Carnet,
  sessionId: string,
  options: StatusLineOptions = {},
): void {
  const path = statusLinePath(sessionId, options.env);
  const session = carnet.sessions.get(sessionId);
  if (!session || session.status === 'archived') {
    rmSync(path, { force: true });
    return;
  }
  const line = renderStatusLine(carnet.status.view(session), options.lag ?? null);
  mkdirSync(join(path, '..'), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, line ? `${line}\n` : '');
  renameSync(temporary, path);
}
