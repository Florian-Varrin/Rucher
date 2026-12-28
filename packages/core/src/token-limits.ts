import { lenientSetting } from '@rucher/config';
import type { Agent, TokenLimit } from '@rucher/carnet';
import { DEFAULT_HARNESS, type ModelInfo, modelNamed } from '@rucher/protocol';
import { OUT_OF_TOKENS, PAUSED_NOTE, tokensCause } from '@rucher/render';
import { rucherPaths } from '@rucher/system';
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
        limit.choice === 'substitute' ||
        limit.until === null ||
        Date.parse(limit.until) > now.getTime()) &&
      coversModel(limit, model),
  );
}

// Those the running server can start agents on.
let runnable: ReadonlySet<string> = new Set([DEFAULT_HARNESS]);

let listed: (harness: string) => readonly ModelInfo[] = () => [];

export function setRunnableHarnesses(
  harnesses: Iterable<string>,
  models: typeof listed = () => [],
): void {
  runnable = new Set(harnesses);
  listed = models;
}

// The model a name stands for, undefined when it cannot be told.
function realModel({ harness, model }: ModelRun): string | undefined {
  const models = listed(harness);
  const own = model === 'default' ? undefined : model;
  if (models.length === 0) return own;
  const row = model === undefined ? models.find((one) => one.default) : modelNamed(models, model);
  // A family the list only shows by a model of it.
  const real = row ?? models.find((one) => own && one.resolved?.split('-').includes(own));
  return real?.resolved ?? (real?.id === 'default' ? undefined : real?.id);
}

export const runsHarness = (harness: string): boolean => runnable.has(harness);

export interface ModelRun {
  harness: string;
  // Absent: the harness's own default.
  model?: string | undefined;
}

export type Substitute = { run: ModelRun } | { reason: string };

export const runName = ({ harness, model }: ModelRun): string =>
  model ?? `the default model of ${harnessName(harness)}`;

function parseRun(value: string): ModelRun {
  const slash = value.indexOf('/');
  return slash === -1
    ? { harness: value }
    : { harness: value.slice(0, slash), model: value.slice(slash + 1) };
}

// The exact model, then a word of it, then its harness whatever the model.
function equivalentOf(
  carnet: Pick<Carnet, 'env' | 'workspace'>,
  harness: string,
  models: readonly string[],
): string | undefined {
  const set = (lenientSetting(
    rucherPaths(carnet.env).config,
    carnet.workspace,
    'tokens.equivalents',
  ) ?? {}) as Record<string, string>;
  const words = models.flatMap((model) => [model, ...model.toLowerCase().split(/[^a-z0-9]+/)]);
  const key = [...words.map((word) => `${harness}/${word}`), harness].find((one) => set[one]);
  return key === undefined ? undefined : set[key];
}

/** What would go on for an agent of this model, held by this limit, or why nothing can. */
export function substituteFor(
  carnet: Carnet,
  limit: TokenLimit,
  agent: { harness?: string | null; model?: string | null | undefined },
): Substitute {
  const harness = agent.harness ?? DEFAULT_HARNESS;
  // One launched with no model ran the one the limit names.
  const models = agent.model ? [agent.model] : limit.models;
  const value = equivalentOf(carnet, harness, models);
  if (value === undefined) {
    const of = models[0] ? `${harness}/${models[0]}` : harness;
    return { reason: `no equivalent of ${of} is set in tokens.equivalents` };
  }
  const run = parseRun(value);
  if (!runsHarness(run.harness)) {
    return { reason: `this server cannot run ${harnessName(run.harness)}` };
  }
  const limits = carnet.tokenLimits.list();
  const out = (model: string | undefined, among = limits) =>
    blockingLimit(among, run.harness, model, carnet.now());
  const tooOut = { reason: `${runName(run)} is out of tokens too` };
  if (out(run.model)) return tooOut;
  // A limit on some models may be the one of a model that is not told.
  const narrow = limits.filter(
    (one) => one.models.length > 0 && out(one.models[0], [one]) !== undefined,
  );
  if (narrow.length > 0) {
    const real = realModel(run);
    if (real === undefined) return { reason: `${runName(run)} may be the limited model` };
    if (out(real)) return tooOut;
  }
  return { run };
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

/** Whether something is asked of one whose work is handed in; always so before that. */
export function askedSince(carnet: Carnet, agent: Agent): boolean {
  const { id, status, pendingStatus, doneAt } = agent;
  if (!doneAt || status === 'discussing' || (status === 'running' && !pendingStatus)) return true;
  const entry = carnet.agents.roomEntries().find((one) => one.id === id)?.entry as
    | { messages?: unknown[]; cut?: string; thread?: number }
    | undefined;
  return (
    !!entry?.messages?.length ||
    entry?.cut !== undefined ||
    entry?.thread !== undefined ||
    carnet.agents.keptMessages().some((message) => message.agentId === id)
  );
}

/** The harness a held agent or session runs on. */
export function holdHarness(carnet: Carnet, { subject }: { subject: string }): string {
  const [kind, id] = subject.split(':') as [string, string];
  const held = kind === 'session' ? carnet.sessions.get(id) : carnet.agents.byId(Number(id));
  return held?.harness ?? DEFAULT_HARNESS;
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
