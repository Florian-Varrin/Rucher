import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import {
  type Carnet,
  formatClock,
  listWorkspaces,
  openWorkspaceCarnet,
  type Session,
  shortId,
  workspaceLastActive,
} from '@rucher/carnet';
import { CliError, withWorkspace } from '../session.ts';

export function pickerSessions(carnet: Carnet): Session[] {
  const sessions = carnet.sessions.list({ includeTemp: true });
  return [
    ...sessions.filter((session) => session.name),
    ...sessions.filter((session) => !session.name),
  ];
}

function lastUse(at: string, now: Date): string {
  const date = new Date(at);
  return date.toDateString() === now.toDateString()
    ? formatClock(date)
    : date.toISOString().slice(0, 10);
}

export function pickerLines(sessions: readonly Session[], now = new Date()): string[] {
  return table(
    sessions.map((session, index) => [
      String(index + 1),
      session.name ?? shortId(session.id),
      session.kind,
      session.status,
      lastUse(session.lastActiveAt, now),
      shortId(session.id),
    ]),
  );
}

function table(rows: readonly string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, column) =>
    Math.max(...rows.map((row) => (row[column] ?? '').length)),
  );
  return rows.map((row) =>
    row
      .map((cell, column) => (column < row.length - 1 ? cell.padEnd(widths[column] ?? 0) : cell))
      .join('  '),
  );
}

function hasFzf(): boolean {
  return spawnSync('fzf', ['--version'], { stdio: 'ignore' }).status === 0;
}

function pickWithFzf<T>(
  items: readonly T[],
  lines: readonly string[],
  label: string,
): T | undefined {
  const result = spawnSync('fzf', ['--with-nth=2..', '--no-sort', `--prompt=${label}> `], {
    input: lines.join('\n'),
    stdio: ['pipe', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
  const index = Number(result.stdout?.trim().split(/\s+/)[0]);
  return items[index - 1];
}

async function pickFromList<T>(
  items: readonly T[],
  lines: readonly string[],
  label: string,
): Promise<T | undefined> {
  process.stderr.write(`${lines.join('\n')}\n`);
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await prompt.question(`${label} number> `);
    return items[Number(answer.trim()) - 1];
  } finally {
    prompt.close();
  }
}

function pick<T>(
  items: readonly T[],
  lines: readonly string[],
  label: string,
): Promise<T | undefined> {
  return hasFzf()
    ? Promise.resolve(pickWithFzf(items, lines, label))
    : pickFromList(items, lines, label);
}

export async function pickSession(carnet: Carnet): Promise<Session> {
  const sessions = pickerSessions(carnet);
  const workspace = carnet.workspace?.name;
  if (sessions.length === 0) {
    throw new CliError(
      'No session to resume in this workspace',
      withWorkspace('rucher new <name>', workspace),
    );
  }
  if (!process.stdin.isTTY) {
    throw new CliError(
      'No session given',
      withWorkspace('rucher resume <name, id or id prefix>', workspace),
    );
  }
  const picked = await pick(sessions, pickerLines(sessions), 'session');
  if (!picked) throw new CliError('No session picked');
  return picked;
}

export interface WorkspaceChoice {
  name: string;
  lastActiveAt: string | undefined;
}

// Most recently used first, so the usual workspace is one keystroke away.
export function workspaceChoices(env: NodeJS.ProcessEnv): WorkspaceChoice[] {
  const carnet = openWorkspaceCarnet(null, { env });
  try {
    const lastActive = workspaceLastActive(carnet.db);
    return listWorkspaces(env)
      .map((workspace) => ({ name: workspace.name, lastActiveAt: lastActive.get(workspace.name) }))
      .sort(
        (a, b) =>
          (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? '') ||
          a.name.localeCompare(b.name),
      );
  } finally {
    carnet.close();
  }
}

export function workspaceLines(choices: readonly WorkspaceChoice[], now = new Date()): string[] {
  return table(
    choices.map((choice, index) => [
      String(index + 1),
      choice.name,
      choice.lastActiveAt ? lastUse(choice.lastActiveAt, now) : 'never',
    ]),
  );
}

export async function pickWorkspace(
  choices: readonly WorkspaceChoice[],
): Promise<string | undefined> {
  return (await pick(choices, workspaceLines(choices), 'workspace'))?.name;
}
