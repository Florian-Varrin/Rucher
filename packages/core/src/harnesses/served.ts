import { DEFAULT_HARNESS, type Effort, type ModelInfo, modelNamed } from '@rucher/protocol';
import type { Session } from '@rucher/carnet';

/** A harness the running server holds: what it offers, and why it cannot run for now. */
export interface ServedHarness {
  id: string;
  // Undefined until read.
  models(): readonly ModelInfo[] | undefined;
  efforts(model: string): readonly Effort[];
  unusable(): string | undefined;
  forks: boolean;
}

export interface HarnessCatalogue {
  models?: readonly ModelInfo[] | undefined;
  efforts?: ((model: string) => readonly string[]) | undefined;
  // Why no agent can run on it.
  unavailable?: string | undefined;
}

// Undefined outside a server, which then runs the default harness only.
let served: ReadonlyMap<string, ServedHarness> | undefined;

export function serveHarnesses(harnesses: readonly ServedHarness[]): void {
  served = new Map(harnesses.map((harness) => [harness.id, harness]));
}

export const servedHarness = (id: string): ServedHarness | undefined => served?.get(id);

export const servedHarnessIds = (): string[] => (served ? [...served.keys()] : [DEFAULT_HARNESS]);

export const usableHarnessIds = (): string[] =>
  servedHarnessIds().filter((id) => !served?.get(id)?.unusable());

export const runsHarness = (harness: string): boolean =>
  served ? served.has(harness) : harness === DEFAULT_HARNESS;

/** What each harness offers a session; `own` is what was read of the session's. */
export function harnessCatalogue(
  session: Pick<Session, 'interface' | 'harness'>,
  own: HarnessCatalogue,
): (harness: string) => HarnessCatalogue {
  return (harness) => {
    // The interface's own rule refuses the other harnesses.
    if (session.interface === DEFAULT_HARNESS) return own;
    const one = served?.get(harness);
    const unavailable = one?.unusable();
    if (harness === (session.harness ?? DEFAULT_HARNESS)) return { ...own, unavailable };
    if (!one) return { unavailable: 'the server does not run it' };
    return { models: one.models(), efforts: (model) => one.efforts(model), unavailable };
  };
}

/**
 * The efforts to offer for a run, and which of the said values its harness does not take. An unread
 * model list refuses no model.
 */
export function modelOffer(
  catalogue: HarnessCatalogue,
  said: { model?: string | undefined; effort?: Effort | undefined },
  run: { model: string | null | undefined; cold: boolean },
): { taken: readonly Effort[] | undefined; unheld: ('model' | 'effort')[] } {
  const offered = catalogue.models ?? [];
  const unheldModel =
    !!said.model && offered.length > 0 && !modelNamed(offered, said.model) ? said.model : null;
  // A cold run with no model named takes the account's default one.
  const runs =
    (run.model === unheldModel ? null : run.model) ??
    (run.cold ? offered.find((one) => one.default)?.id : undefined);
  const taken = runs
    ? (modelNamed(offered, runs)?.efforts ?? (catalogue.efforts?.(runs) as Effort[] | undefined))
    : undefined;
  return {
    taken,
    unheld: [
      ...(unheldModel ? ['model' as const] : []),
      ...(said.effort && taken && !taken.includes(said.effort) ? ['effort' as const] : []),
    ],
  };
}
