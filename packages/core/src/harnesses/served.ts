import { DEFAULT_HARNESS, type Effort, type ModelInfo } from '@rucher/protocol';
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
