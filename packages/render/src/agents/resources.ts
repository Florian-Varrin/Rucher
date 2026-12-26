import { formatTokens } from '../usage.ts';

/** What an agent has used against its limits; a part nobody knows is absent. */
export interface AgentResources {
  rounds?: { used: number; rounds: number } | undefined;
  elapsedMs?: number | undefined;
  // Seconds, from autonomy.budget.timeout.
  timeout?: number | undefined;
  tokens?: { used?: number | undefined; limit?: number | undefined } | undefined;
  context?: { tokens: number; compactAt?: number | undefined } | undefined;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = seconds / 3600;
  if (hours < 48) return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} h`;
  return `${Math.round(hours / 24)} d`;
}

function tokenPart({ used, limit }: NonNullable<AgentResources['tokens']>): string | undefined {
  if (used === undefined)
    return limit === undefined ? undefined : `tokens ${formatTokens(limit)} at most`;
  return `tokens ${formatTokens(used)}${limit === undefined ? '' : ` / ${formatTokens(limit)}`}`;
}

// Under a minute, the time tells nothing unless there is a timeout to measure it against.
function timePart(elapsedMs: number | undefined, timeout: number | undefined): string | undefined {
  if (elapsedMs === undefined || (elapsedMs < 60_000 && timeout === undefined)) return undefined;
  const limit = timeout === undefined ? '' : ` / ${formatDuration(timeout)}`;
  return `${formatDuration(elapsedMs / 1000)}${limit}`;
}

/** The parts of an agent's resources, joined; undefined when nothing is known. */
export function resourcesText(resources: AgentResources): string | undefined {
  const { rounds, tokens, context } = resources;
  const parts = [
    rounds && `rounds sent back ${rounds.used}/${rounds.rounds}`,
    timePart(resources.elapsedMs, resources.timeout),
    tokens && tokenPart(tokens),
    context &&
      `context ${formatTokens(context.tokens)}${context.compactAt === undefined ? '' : ` / ${formatTokens(context.compactAt)} before compaction`}`,
  ].filter((part): part is string => typeof part === 'string');
  return parts.length ? parts.join(' · ') : undefined;
}

export function resourcesLine(resources: AgentResources): string | undefined {
  const text = resourcesText(resources);
  return text && `Resources: ${text}`;
}
