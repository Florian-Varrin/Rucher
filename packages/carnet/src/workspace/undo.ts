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
