import {
  AGENT_BY_NAME_SQL,
  clearAgentStop,
  type Agent,
  type AgentContext,
  type AgentRow,
  getAgentById,
  getSession,
  publishPending,
  toAgent,
} from '@rucher/carnet';
import { type Ctx, nowIso } from '@rucher/carnet';
import type { TranscriptUsage } from './harnesses/registry.ts';

export const PAIRING_WINDOW_MILLISECONDS = 60_000;
export const STOPPED_NOTE = 'turn ended without agent_done, waiting';
export const STOP_NUDGE =
  'Call agent_done with your report as your last tool action, then reply with one line. If you are waiting on a background task, call agent_update with what you wait on and stop.';

export function byHarnessAgentId(
  ctx: Ctx,
  session: string,
  harnessAgentId: string,
): Agent | undefined {
  const row = ctx.db
    .prepare(
      `SELECT * FROM agents WHERE session = ? AND harness_agent_id = ?
       ORDER BY status = 'closed', id DESC LIMIT 1`,
    )
    .get(session, harnessAgentId) as AgentRow | undefined;
  return row && toAgent(row);
}

function unpairedByName(ctx: Ctx, session: string, names: readonly string[]): AgentRow | undefined {
  for (const name of names) {
    const row = ctx.db
      .prepare(
        `SELECT * FROM agents
         WHERE session = ? AND name = ? AND status != 'closed' AND harness_agent_id IS NULL`,
      )
      .get(session, name) as AgentRow | undefined;
    if (row) return row;
  }
  return undefined;
}

export function unpairedAgent(
  ctx: Ctx,
  session: string,
  names: readonly string[],
): Agent | undefined {
  const row = unpairedByName(ctx, session, names);
  return row && toAgent(row);
}

// An agent whose kind hands in a plan, registered but not launched yet.
export function pendingPlanAgent(ctx: Ctx, session: string): Agent | undefined {
  const row = ctx.db
    .prepare(
      `SELECT * FROM agents
       WHERE session = ? AND status = 'running' AND harness_agent_id IS NULL
         AND (
           EXISTS (SELECT 1 FROM json_each(kind_def, '$.produces') WHERE value = 'plan')
           OR EXISTS (SELECT 1 FROM json_each(kind_def, '$.produces.declared') WHERE value = 'plan')
         )
       ORDER BY started_at ASC, id ASC LIMIT 1`,
    )
    .get(session) as AgentRow | undefined;
  return row && toAgent(row);
}

export function requestLaunch(ctx: Ctx, session: string, name: string): void {
  ctx.db
    .prepare(
      "UPDATE agents SET launch_requested_at = ? WHERE session = ? AND name = ? AND status != 'closed'",
    )
    .run(nowIso(ctx), session, name);
}

// Helpers (Explore, general-purpose) never stand in: only a fork or a Rucher cold agent can be
// the launch an agent waits for. No type at all keeps the fallbacks for harnesses that send none.
export function pairsByFallback(agentType: string | undefined): boolean {
  return agentType === undefined || agentType === 'fork' || /^rucher[\w-]*:/.test(agentType);
}

function openByName(ctx: Ctx, session: string, names: readonly string[]): AgentRow | undefined {
  for (const name of names) {
    const row = ctx.db
      .prepare(`SELECT * FROM agents WHERE session = ? AND name = ? AND status != 'closed'`)
      .get(session, name) as AgentRow | undefined;
    if (row) return row;
  }
  return undefined;
}

// Only the harness knows how the agent was really launched.
function contextOf(agentType: string | undefined): AgentContext | null {
  if (agentType === 'fork') return 'fork';
  return agentType !== undefined && /^rucher[\w-]*:/.test(agentType) ? 'cold' : null;
}

function pairWith(
  ctx: Ctx,
  session: string,
  id: number,
  harnessAgentId: string,
  agentType: string | undefined,
): Agent | undefined {
  ctx.db
    .prepare(
      `UPDATE agents SET harness_agent_id = ?, launch_requested_at = NULL, context = COALESCE(?, context)
       WHERE id = ?`,
    )
    .run(harnessAgentId, contextOf(agentType), id);
  const agent = byHarnessAgentId(ctx, session, harnessAgentId);
  return agent && resumed(ctx, agent);
}

// A name from the subagent pairs exactly, taking the agent back from a fallback holder since two
// subagents never carry one name. Then the agent an Agent call announced; only then does the oldest
// unpaired, unblocked agent of the last minute stand in, and the stop corrects it by name.
export function pairSubagent(
  ctx: Ctx,
  session: string,
  harnessAgentId: string,
  names: readonly string[] = [],
  agentType?: string,
): Agent | undefined {
  const paired = byHarnessAgentId(ctx, session, harnessAgentId);
  if (paired) return resumed(ctx, paired);
  const named = openByName(ctx, session, names);
  if (named) return pairWith(ctx, session, Number(named.id), harnessAgentId, agentType);
  if (!pairsByFallback(agentType)) return undefined;
  const since = new Date(ctx.now().getTime() - PAIRING_WINDOW_MILLISECONDS).toISOString();
  const row =
    (ctx.db
      .prepare(
        `SELECT * FROM agents
         WHERE session = ? AND status != 'closed' AND harness_agent_id IS NULL
           AND launch_requested_at >= ?
         ORDER BY launch_requested_at ASC, id ASC LIMIT 1`,
      )
      .get(session, since) as AgentRow | undefined) ??
    (ctx.db
      .prepare(
        `SELECT * FROM agents
         WHERE session = ? AND status = 'running' AND harness_agent_id IS NULL AND blocked_on IS NULL
           AND started_at >= ?
         ORDER BY started_at ASC, id ASC LIMIT 1`,
      )
      .get(session, since) as AgentRow | undefined);
  return row && pairWith(ctx, session, Number(row.id), harnessAgentId, agentType);
}

function byName(ctx: Ctx, session: string, name: string): Agent | undefined {
  const row = ctx.db.prepare(AGENT_BY_NAME_SQL).get(session, name) as AgentRow | undefined;
  return row && toAgent(row);
}

function setHarnessAgentId(ctx: Ctx, id: number, harnessAgentId: string | null) {
  ctx.db.prepare('UPDATE agents SET harness_agent_id = ? WHERE id = ?').run(harnessAgentId, id);
}

// A name only overrides the provisional pair when it designates an existing agent, so a
// free-text Agent description never unpairs the right fork.
function repairByName(ctx: Ctx, session: string, harnessAgentId: string, names: string[]) {
  const named = names.map((name) => byName(ctx, session, name)).find(Boolean);
  if (!named || named.harnessAgentId === harnessAgentId) return;
  const holder = byHarnessAgentId(ctx, session, harnessAgentId);
  if (holder) setHarnessAgentId(ctx, holder.id, named.harnessAgentId);
  setHarnessAgentId(ctx, named.id, harnessAgentId);
}

// A launch in parallel can be paired by start order with a sibling's agent; its name, readable once
// it runs, puts it back on its own before the guard judges its calls.
export function confirmSubagent(
  ctx: Ctx,
  session: string,
  harnessAgentId: string,
  names: string[],
): Agent | undefined {
  repairByName(ctx, session, harnessAgentId, names);
  const agent = byHarnessAgentId(ctx, session, harnessAgentId);
  return agent && resumed(ctx, agent);
}

// Agents the start-order fallback could still pick: more than none means a pairing just made by it
// may belong to a sibling.
export function fallbackCandidates(ctx: Ctx, session: string): number {
  const since = new Date(ctx.now().getTime() - PAIRING_WINDOW_MILLISECONDS).toISOString();
  const row = ctx.db
    .prepare(
      `SELECT COUNT(*) AS count FROM agents
       WHERE session = ? AND harness_agent_id IS NULL AND status != 'closed'
         AND (launch_requested_at >= ?
           OR (status = 'running' AND blocked_on IS NULL AND started_at >= ?))`,
    )
    .get(session, since, since) as { count: number };
  return Number(row.count);
}

export function stopSubagent(
  ctx: Ctx,
  session: string,
  harnessAgentId: string,
  names: string[] = [],
  usage?: TranscriptUsage,
): Agent | undefined {
  repairByName(ctx, session, harnessAgentId, names);
  const agent = byHarnessAgentId(ctx, session, harnessAgentId);
  return agent && agentTurnEnded(ctx, agent, usage);
}

/** What keeps a stopping agent going once: it is still running with its end not yet declared. */
export function stopNudge(agent: Agent | undefined): string | undefined {
  // An orchestrator ends its turn between wakes, and never hands in.
  if (!agent || agent.role === 'orchestrator') return undefined;
  return agent.status === 'running' && !agent.pendingStatus ? STOP_NUDGE : undefined;
}

export function nudgeSubagent(
  ctx: Ctx,
  session: string,
  harnessAgentId: string,
  names: string[] = [],
): string | undefined {
  repairByName(ctx, session, harnessAgentId, names);
  return stopNudge(byHarnessAgentId(ctx, session, harnessAgentId));
}

/** The end of an agent's turn, whatever runs it: its pending end is published, else it is noted stopped. */
export function agentTurnEnded(ctx: Ctx, agent: Agent, usage?: TranscriptUsage): Agent | undefined {
  if (agent.pendingStatus) {
    publishPending(ctx, agent.id, usage ? { usage } : undefined);
    return getAgentById(ctx, agent.id);
  }
  if (agent.status !== 'running') {
    if (usage) attachUsage(ctx, agent.id, usage);
    return undefined;
  }
  // Only agent_done finishes an agent: one that ended its turn may be waiting on background tasks.
  setNote(ctx, agent.id, STOPPED_NOTE);
  return getAgentById(ctx, agent.id);
}

function setNote(ctx: Ctx, id: number, note: string | null): void {
  ctx.db
    .prepare('UPDATE agents SET note = ?, updated_at = ? WHERE id = ?')
    .run(note, nowIso(ctx), id);
}

function writtenBeforeHolder(ctx: Ctx, agent: Agent): boolean {
  const holder = getSession(ctx, agent.session)?.attachedTo;
  return holder?.kind === 'interactive' && Date.parse(agent.updatedAt) < Date.parse(holder.at);
}

function resumed(ctx: Ctx, agent: Agent): Agent {
  if (agent.stopped) clearAgentStop(ctx, agent.id);
  // Moves the date of its last write: an older one reads as left by an earlier process.
  if (agent.stopped || writtenBeforeHolder(ctx, agent)) setNote(ctx, agent.id, agent.note);
  const running = { ...agent, stopped: null };
  if (running.status !== 'running' || running.note !== STOPPED_NOTE) return running;
  setNote(ctx, agent.id, null);
  return { ...running, note: null };
}

// The stop can arrive after the fallback published the agent: its finished event still gets the usage.
function attachUsage(ctx: Ctx, agentId: number, usage: TranscriptUsage): void {
  const row = ctx.db
    .prepare(
      "SELECT id, payload FROM events WHERE agent_id = ? AND type = 'finished' ORDER BY id DESC LIMIT 1",
    )
    .get(agentId) as { id: number; payload: string | null } | undefined;
  if (!row) return;
  const payload = row.payload === null ? {} : (JSON.parse(row.payload) as Record<string, unknown>);
  if (payload.usage) return;
  ctx.db
    .prepare('UPDATE events SET payload = ? WHERE id = ?')
    .run(JSON.stringify({ ...payload, usage }), row.id);
}
