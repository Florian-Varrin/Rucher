import { randomUUID } from 'node:crypto';
import type { Ctx } from './context.ts';
import { transaction } from './db/transaction.ts';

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
       WHERE line.session = ? ORDER BY line.at DESC, line.rowid DESC LIMIT ?`,
    )
    .all(session, limit) as unknown as (AgentLine & { jobTitle: string | null })[];
  return rows.reverse().map(({ jobTitle, ...line }) => (jobTitle ? { ...line, jobTitle } : line));
}

export function purgeAgentLines(ctx: Ctx, olderThanDays = AGENT_LINES_KEEP_DAYS): number {
  const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MILLISECONDS).toISOString();
  return Number(ctx.db.prepare('DELETE FROM agent_lines WHERE at < ?').run(cutoff).changes);
}
