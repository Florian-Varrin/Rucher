import { type CarnetStore, type MachineAsk, machineLead, machineQuestionText } from '@rucher/core';
import { RucherError } from '@rucher/protocol';

/** How long an orchestrator has to answer before the plain rule applies. */
export const ANSWER_MS = 60_000;

export interface Lead {
  id: number;
  name: string;
  job: number;
}

export interface Choice {
  // What an answer is settled with.
  key: string;
  name: string;
  detail: string;
  cost?: number;
}

export interface Question {
  kind: MachineAsk;
  state: string;
  choices: readonly Choice[];
  // The points an answer may take now, and them as a percentage of the machine; absent when it
  // takes none.
  budget?: { free: () => number; share: (points: number) => number };
  // Whether one of them can still be picked; absent when all can.
  waits?: (key: string) => boolean;
  // The keys in the order picked; absent without an answer.
  settle: (picked: string[] | undefined) => void;
}

export interface ChooserOptions {
  store: () => CarnetStore;
  send: (lead: number, text: string) => boolean;
  answerMs?: number | undefined;
  log: (line: string) => void;
}

/** What the server asks the orchestrators about the machine: one open question each. */
export class Chooser {
  private readonly open = new Map<number, Question & { timer: NodeJS.Timeout }>();

  constructor(private readonly options: ChooserOptions) {}

  /** Who chooses for this agent, if an orchestrator does. */
  leadOf(agent: number): Lead | undefined {
    try {
      const store = this.options.store();
      const row = store.workspace(null).agents.byId(agent);
      const lead = row && machineLead(store.forSession(row.session), row);
      return lead && { id: lead.id, name: lead.name, job: lead.job! };
    } catch (error) {
      this.options.log(`agent ${agent}: no orchestrator read: ${(error as Error).message}`);
      return undefined;
    }
  }

  nameOf(agent: number): string {
    return this.options.store().workspace(null).agents.byId(agent)?.name ?? String(agent);
  }

  asking(lead: number): MachineAsk | undefined {
    return this.open.get(lead)?.kind;
  }

  ask(lead: Lead, question: Question): boolean {
    const answerMs = this.options.answerMs ?? ANSWER_MS;
    const { kind, state, choices } = question;
    const text = machineQuestionText({
      kind,
      state,
      choices,
      lead: lead.name,
      job: lead.job,
      seconds: Math.round(answerMs / 1000),
    });
    if (!this.options.send(lead.id, text)) return false;
    // A newer question leaves the older one to the plain rule.
    const older = this.open.get(lead.id);
    this.drop(lead.id);
    const timer = setTimeout(() => {
      this.open.delete(lead.id);
      this.options.log(`orchestrator ${lead.name} did not answer: the plain rule applies`);
      question.settle(undefined);
    }, answerMs);
    timer.unref();
    this.open.set(lead.id, { ...question, timer });
    older?.settle(undefined);
    return true;
  }

  pick(lead: number, names: readonly string[]): string {
    const question = this.open.get(lead);
    if (!question) {
      throw new RucherError('INVALID_INPUT', 'No question is open: the server has decided');
    }
    const picked = names.map((name) => question.choices.find((choice) => choice.name === name));
    if (picked.length === 0 || picked.includes(undefined) || new Set(names).size < names.length) {
      const offered = question.choices.map(({ name }) => name).join(', ');
      throw new RucherError('INVALID_INPUT', `Pick among ${offered}, each once`);
    }
    const gone = picked.find((choice) => question.waits?.(choice!.key) === false);
    if (gone) {
      throw new RucherError('INVALID_INPUT', `${gone.name} no longer waits: pick among the others`);
    }
    if (question.budget) {
      const cost = picked.reduce((sum, choice) => sum + (choice!.cost ?? 0), 0);
      const { share } = question.budget;
      const room = question.budget.free();
      if (cost > room) {
        throw new RucherError(
          'INVALID_INPUT',
          `These take ${share(cost)}% of the machine and ${share(Math.max(room, 0))}% is free: pick fewer`,
        );
      }
    }
    this.drop(lead);
    question.settle(picked.map((choice) => choice!.key));
    return 'Noted. End your turn.';
  }

  /** Drops the question of this kind, if it is still the open one: it is not settled. */
  cancel(lead: number, kind: MachineAsk): void {
    if (this.open.get(lead)?.kind === kind) this.drop(lead);
  }

  stop(): void {
    for (const lead of this.open.keys()) this.drop(lead);
  }

  private drop(lead: number): void {
    clearTimeout(this.open.get(lead)?.timer);
    this.open.delete(lead);
  }
}
