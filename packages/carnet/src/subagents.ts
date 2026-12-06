import {
  AGENT_BY_NAME_SQL,
  type Agent,
  type AgentContext,
  type AgentRow,
  moveAgentStatus,
  publishPending,
  toAgent,
} from './agents.ts';
import { type Ctx, nowIso } from './context.ts';
import { logEvent } from './events.ts';
import type { TranscriptUsage } from './hosts/host.ts';

export const PAIRING_WINDOW_MILLISECONDS = 60_000;
export const STOPPED_NOTE = 'stopped without agent_done';

export function byHostAgentId(ctx: Ctx, session: string, hostAgentId: string): Agent | undefined {
  const row = ctx.db
    .prepare(
      `SELECT * FROM agents WHERE session = ? AND host_agent_id = ?
       ORDER BY status = 'closed', id DESC LIMIT 1`,
    )
    .get(session, hostAgentId) as AgentRow | undefined;
  return row && toAgent(row);
}

function unpairedByName(ctx: Ctx, session: string, names: readonly string[]): AgentRow | undefined {
  for (const name of names) {
    const row = ctx.db
      .prepare(
        `SELECT * FROM agents
         WHERE session = ? AND name = ? AND status != 'closed' AND host_agent_id IS NULL`,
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
       WHERE session = ? AND status = 'running' AND host_agent_id IS NULL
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
// the launch an agent waits for. No type at all keeps the fallbacks for hosts that send none.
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

// Only the host knows how the agent was really launched.
function contextOf(agentType: string | undefined): AgentContext | null {
  if (agentType === 'fork') return 'fork';
  return agentType !== undefined && /^rucher[\w-]*:/.test(agentType) ? 'cold' : null;
}

function pairWith(
  ctx: Ctx,
  session: string,
  id: number,
  hostAgentId: string,
  agentType: string | undefined,
): Agent | undefined {
  ctx.db
    .prepare(
      `UPDATE agents SET host_agent_id = ?, launch_requested_at = NULL, context = COALESCE(?, context)
       WHERE id = ?`,
    )
    .run(hostAgentId, contextOf(agentType), id);
  return byHostAgentId(ctx, session, hostAgentId);
}

// A name from the subagent pairs exactly, taking the agent back from a fallback holder since two
// subagents never carry one name. Then the agent an Agent call announced; only then does the oldest
// unpaired, unblocked agent of the last minute stand in, and the stop corrects it by name.
export function pairSubagent(
  ctx: Ctx,
  session: string,
  hostAgentId: string,
  names: readonly string[] = [],
  agentType?: string,
): Agent | undefined {
  const paired = byHostAgentId(ctx, session, hostAgentId);
  if (paired) return paired;
  const named = openByName(ctx, session, names);
  if (named) return pairWith(ctx, session, Number(named.id), hostAgentId, agentType);
  if (!pairsByFallback(agentType)) return undefined;
  const since = new Date(ctx.now().getTime() - PAIRING_WINDOW_MILLISECONDS).toISOString();
  const row =
    (ctx.db
      .prepare(
        `SELECT * FROM agents
         WHERE session = ? AND status != 'closed' AND host_agent_id IS NULL
           AND launch_requested_at >= ?
         ORDER BY launch_requested_at ASC, id ASC LIMIT 1`,
      )
      .get(session, since) as AgentRow | undefined) ??
    (ctx.db
      .prepare(
        `SELECT * FROM agents
         WHERE session = ? AND status = 'running' AND host_agent_id IS NULL AND blocked_on IS NULL
           AND started_at >= ?
         ORDER BY started_at ASC, id ASC LIMIT 1`,
      )
      .get(session, since) as AgentRow | undefined);
  return row && pairWith(ctx, session, Number(row.id), hostAgentId, agentType);
}

function byName(ctx: Ctx, session: string, name: string): Agent | undefined {
  const row = ctx.db.prepare(AGENT_BY_NAME_SQL).get(session, name) as AgentRow | undefined;
  return row && toAgent(row);
}

function setHostAgentId(ctx: Ctx, id: number, hostAgentId: string | null) {
  ctx.db.prepare('UPDATE agents SET host_agent_id = ? WHERE id = ?').run(hostAgentId, id);
}

// A name only overrides the provisional pair when it designates an existing agent, so a
// free-text Agent description never unpairs the right fork.
function repairByName(ctx: Ctx, session: string, hostAgentId: string, names: string[]) {
  const named = names.map((name) => byName(ctx, session, name)).find(Boolean);
  if (!named || named.hostAgentId === hostAgentId) return;
  const holder = byHostAgentId(ctx, session, hostAgentId);
  if (holder) setHostAgentId(ctx, holder.id, named.hostAgentId);
  setHostAgentId(ctx, named.id, hostAgentId);
}

// A launch in parallel can be paired by start order with a sibling's agent; its name, readable once
// it runs, puts it back on its own before the guard judges its calls.
export function confirmSubagent(
  ctx: Ctx,
  session: string,
  hostAgentId: string,
  names: string[],
): Agent | undefined {
  repairByName(ctx, session, hostAgentId, names);
  return byHostAgentId(ctx, session, hostAgentId);
}

// Agents the start-order fallback could still pick: more than none means a pairing just made by it
// may belong to a sibling.
export function fallbackCandidates(ctx: Ctx, session: string): number {
  const since = new Date(ctx.now().getTime() - PAIRING_WINDOW_MILLISECONDS).toISOString();
  const row = ctx.db
    .prepare(
      `SELECT COUNT(*) AS count FROM agents
       WHERE session = ? AND host_agent_id IS NULL AND status != 'closed'
         AND (launch_requested_at >= ?
           OR (status = 'running' AND blocked_on IS NULL AND started_at >= ?))`,
    )
    .get(session, since, since) as { count: number };
  return Number(row.count);
}

export function stopSubagent(
  ctx: Ctx,
  session: string,
  hostAgentId: string,
  names: string[] = [],
  usage?: TranscriptUsage,
): Agent | undefined {
  repairByName(ctx, session, hostAgentId, names);
  const agent = byHostAgentId(ctx, session, hostAgentId);
  if (agent && agent.status !== 'running' && usage) attachUsage(ctx, agent.id, usage);
  if (!agent || agent.status !== 'running') return undefined;
  const payload = usage ? { usage } : undefined;
  if (agent.pendingStatus) {
    publishPending(ctx, agent.id, payload);
    return byHostAgentId(ctx, session, hostAgentId);
  }
  moveAgentStatus(ctx, agent.id, 'review', STOPPED_NOTE);
  logEvent(ctx, session, {
    type: 'finished',
    agent: agent.name,
    agentId: agent.id,
    note: STOPPED_NOTE,
    payload,
  });
  return byHostAgentId(ctx, session, hostAgentId);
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
