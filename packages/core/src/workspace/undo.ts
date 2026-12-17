import { RucherError } from '@rucher/protocol';
import { renameSync } from 'node:fs';
import { join } from 'node:path';

export interface UndoStep {
  // The shell command that does the same by hand, printed when the step itself fails.
  command: string;
  run: () => void;
}

export interface UndoOutcome {
  undone: string[];
  left: string[];
}

export class UndoList {
  private readonly steps: UndoStep[] = [];

  push(step: UndoStep): void {
    this.steps.push(step);
  }

  // Once one step fails, the later ones would act on a half-restored tree, so they are only listed.
  undo(): UndoOutcome {
    const outcome: UndoOutcome = { undone: [], left: [] };
    for (const step of [...this.steps].reverse()) {
      if (outcome.left.length) {
        outcome.left.push(step.command);
        continue;
      }
      try {
        step.run();
        outcome.undone.push(step.command);
      } catch {
        outcome.left.push(step.command);
      }
    }
    this.steps.length = 0;
    return outcome;
  }
}

export function shellQuote(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

export function moveTracked(undo: UndoList, move: { from: string; to: string }): void {
  renameSync(move.from, move.to);
  undo.push({
    command: `mv ${shellQuote(move.to)} ${shellQuote(move.from)}`,
    run: () => renameSync(move.to, move.from),
  });
}

export function relocateFailed(error: unknown, undo: UndoList, backup: string): never {
  const outcome = undo.undo();
  const cause = error instanceof Error ? error.message : String(error);
  if (outcome.left.length === 0) {
    if (error instanceof RucherError) throw error;
    throw new RucherError('WORKSPACE_RELOCATE_FAILED', `${cause}; nothing was changed`);
  }
  throw new RucherError(
    'WORKSPACE_RELOCATE_FAILED',
    `${cause}; undo stopped, run by hand:\n${outcome.left.join('\n')}\nDatabase backup: ${join(backup, 'carnet.db')}`,
  );
}
