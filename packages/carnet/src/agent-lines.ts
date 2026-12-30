import { randomUUID } from 'node:crypto';
import type { Ctx } from './context.ts';
import { transaction } from './db/transaction.ts';
import { sanitizeNote } from './status/note.ts';

export const AGENT_LINES_KEEP_DAYS = 7;
export const AGENT_LINES_PAGE = 200;
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

// One line of the agents' log in a session's main chat, kept as it was said.
export interface AgentLine {
  id: string;
  session: string;
  agent: string;
  at: string;
  text: string;
  job: number | null;
  jobTitle?: string;
}

export const AGENT_ACTIONS = ['start', 'stop', 'pause', 'resume', 'promote'] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number];

export interface AgentGesture {
  action: AgentAction;
  by: 'session' | 'orchestrator' | 'user' | 'rucher';
  // The orchestrator's name, when it made it.
  lead?: string;
  // Why it failed, or what still holds it back.
  reason?: string;
  failed?: boolean;
  // The tool call it stands for.
  call?: string;
  // The maker's turn that made it: gestures of two turns are two lines.
  turn?: string;
  // The agent took up its work: a later stop says nothing of this gesture.
  up?: boolean;
  // What the human typed to ask for it, and when: the line then stands there.
  message?: string;
  messageAt?: string;
}

export interface AgentGestureLine extends AgentGesture {
  id: string;
  // Empty when no agent is concerned.
  agent: string;
  at: string;
}

export function addGestureLines(
  ctx: Ctx,
  session: string,
  agents: readonly string[],
  gesture: AgentGesture,
): AgentGestureLine[] {
  return transaction(ctx, () => {
    const insert = ctx.db.prepare(
      'INSERT INTO agent_lines (id, session, agent, at, text, gesture) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const at = ctx.now().toISOString();
    return (agents.length ? agents : ['']).map((agent) => {
      const id = randomUUID();
      insert.run(id, session, agent, at, gesture.action, JSON.stringify(gesture));
      return { ...gesture, id, agent, at };
    });
  });
}

export function failGestureLines(ctx: Ctx, ids: readonly string[], reason: string): void {
  transaction(ctx, () => {
    const update = ctx.db.prepare(
      `UPDATE agent_lines SET gesture = json_set(gesture, '$.failed', json('true'), '$.reason', ?)
       WHERE id = ? AND gesture IS NOT NULL`,
    );
    for (const id of ids) update.run(reason, id);
  });
}

// The starts, promotions and resumes of an agent that has not taken up its work yet.
const OPEN_STARTS = `session = ? AND agent = ? AND gesture IS NOT NULL
  AND json_extract(gesture, '$.action') IN ('start', 'promote', 'resume')
  AND json_extract(gesture, '$.up') IS NULL AND json_extract(gesture, '$.failed') IS NULL`;

export function markAgentStarted(ctx: Ctx, session: string, agent: string): void {
  ctx.db
    .prepare(
      `UPDATE agent_lines SET gesture = json_set(gesture, '$.up', json('true'))
       WHERE ${OPEN_STARTS}`,
    )
    .run(session, agent);
}

export function failAgentStarts(ctx: Ctx, session: string, agent: string, reason: string): void {
  ctx.db
    .prepare(
      `UPDATE agent_lines
       SET gesture = json_set(gesture, '$.failed', json('true'), '$.reason', ?)
       WHERE rowid = (SELECT max(rowid) FROM agent_lines WHERE ${OPEN_STARTS})`,
    )
    .run(sanitizeNote(reason), session, agent);
}

// Oldest first.
export function listGestureLines(ctx: Ctx, session: string): AgentGestureLine[] {
  const rows = ctx.db
    .prepare(
      `SELECT id, agent, at, gesture FROM agent_lines
       WHERE session = ? AND gesture IS NOT NULL ORDER BY at, rowid`,
    )
    .all(session) as unknown as { id: string; agent: string; at: string; gesture: string }[];
  return rows.map(({ gesture, ...row }) => ({ ...(JSON.parse(gesture) as AgentGesture), ...row }));
}

// `at` is when the change happened, not when it was read.
export function addAgentLines(
  ctx: Ctx,
  session: string,
  at: string,
  lines: readonly { agent: string; text: string; job?: number | null | undefined }[],
): AgentLine[] {
  return transaction(ctx, () => {
    const insert = ctx.db.prepare(
      'INSERT INTO agent_lines (id, session, agent, at, text, job) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const title = ctx.db.prepare('SELECT title FROM jobs WHERE id = ? AND session = ?');
    return lines.map((line) => {
      const stored = {
        id: randomUUID(),
        session,
        agent: line.agent,
        at,
        text: line.text,
        job: line.job ?? null,
      };
      insert.run(stored.id, session, stored.agent, at, stored.text, stored.job);
      const found = title.get(stored.job, session) as { title: string } | undefined;
      return found ? { ...stored, jobTitle: found.title } : stored;
    });
  });
}

// The newest `limit` lines, oldest first.
export function listAgentLines(ctx: Ctx, session: string, limit = AGENT_LINES_PAGE): AgentLine[] {
  const rows = ctx.db
    .prepare(
      `SELECT line.id, line.session, line.agent, line.at, line.text, line.job, jobs.title AS jobTitle
       FROM agent_lines AS line
       LEFT JOIN jobs ON jobs.id = line.job AND jobs.session = line.session
       WHERE line.session = ? AND line.gesture IS NULL ORDER BY line.at DESC, line.rowid DESC LIMIT ?`,
    )
    .all(session, limit) as unknown as (AgentLine & { jobTitle: string | null })[];
  return rows.reverse().map(({ jobTitle, ...line }) => (jobTitle ? { ...line, jobTitle } : line));
}

export function purgeAgentLines(ctx: Ctx, olderThanDays = AGENT_LINES_KEEP_DAYS): number {
  const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MILLISECONDS).toISOString();
  return Number(
    ctx.db.prepare('DELETE FROM agent_lines WHERE at < ? AND gesture IS NULL').run(cutoff).changes,
  );
}
