import type { Agent, TokenLimit } from '@rucher/carnet';
import { OUT_OF_TOKENS, PAUSED_NOTE, tokensCause } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { interfacesOfHarness } from './harnesses/registry.ts';
import { numberSetting } from './kinds.ts';

const DEFAULT_NEAR_HOURS = 5;

// From the time left, not from the harness's name for the limit.
export type LimitType = 'near' | 'far' | 'unknown';
export type LimitChoice = 'nothing' | 'wait' | 'substitute';

/** What a limit of each type does by itself. */
export const LIMIT_REACTIONS: Readonly<Record<LimitType, 'ask'>> = {
  near: 'ask',
  far: 'ask',
  unknown: 'ask',
};

export const LIMIT_RECOMMENDED: Readonly<Record<LimitType, LimitChoice>> = {
  near: 'wait',
  far: 'substitute',
  unknown: 'nothing',
};

export function limitType(until: string | null, now: Date, nearHours: number): LimitType {
  if (until === null) return 'unknown';
  return Date.parse(until) - now.getTime() <= nearHours * 3_600_000 ? 'near' : 'far';
}

export function nearHours(carnet: Pick<Carnet, 'env' | 'workspace'>): number {
  return numberSetting(carnet, 'tokens.nearHours') ?? DEFAULT_NEAR_HOURS;
}

export function coversModel(limit: TokenLimit, model: string | null | undefined): boolean {
  if (limit.models.length === 0) return true;
  const words = model?.toLowerCase().split(/[^a-z0-9]+/) ?? [];
  return limit.models.some((name) => words.includes(name));
}

/** The limit that keeps this model from starting now. */
export function blockingLimit(
  limits: readonly TokenLimit[],
  harness: string,
  model: string | null | undefined,
  now: Date,
): TokenLimit | undefined {
  return limits.find(
    (limit) =>
      !limit.lifted &&
      limit.harness === harness &&
      // Waited for, it holds until a turn shows the tokens are back.
      (limit.choice === 'wait' ||
        limit.until === null ||
        Date.parse(limit.until) > now.getTime()) &&
      coversModel(limit, model),
  );
}

export const limitCause = (limit: TokenLimit, now: Date): string => tokensCause(limit.until, now);

/** Paused or kept waiting for a limit, whatever its status. */
export function heldForTokens({ status, stopped, note }: Agent): boolean {
  if (status === 'closed') return false;
  return (
    !!stopped?.cause.startsWith(OUT_OF_TOKENS) ||
    !!note?.startsWith(`${PAUSED_NOTE}: ${OUT_OF_TOKENS}`)
  );
}

/** Whether what it holds was deleted, or its session archived. */
export function holdGone(carnet: Carnet, { subject }: { subject: string }): boolean {
  const [kind, id] = subject.split(':') as [string, string];
  const session = kind === 'session' ? id : carnet.agents.byId(Number(id))?.session;
  const found = session === undefined ? undefined : carnet.sessions.get(session);
  return !found || !!found.archivedAt;
}

/** A hold whose agent went on by other means counts no more. */
export function stillHeld(carnet: Carnet, hold: { subject: string }): boolean {
  if (holdGone(carnet, hold)) return false;
  const [kind, id] = hold.subject.split(':') as [string, string];
  return kind === 'session' || heldForTokens(carnet.agents.byId(Number(id))!);
}

export function harnessName(harness: string): string {
  return interfacesOfHarness(harness)[0]?.displayName ?? harness;
}
