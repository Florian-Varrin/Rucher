import { randomUUID } from 'node:crypto';
import {
  type Agent,
  type Carnet,
  type CarnetStore,
  leadDealtWith,
  leadStays,
  leadWake,
  moveLead,
  noteJobReady,
  runsAgents,
  sessionLeaders,
} from '@rucher/core';
import type { AgentRunners } from './agent-runners.ts';
import type { SessionWakes } from './session-wakes.ts';

const KEY = 'lead:';
// How many start at once, outside what the room of the other agents counts.
const START_SLOTS = 2;

export interface LeadersOptions {
  store: CarnetStore;
  agents: AgentRunners;
  wakes: SessionWakes;
  isOpen: (session: string) => boolean;
  // Nothing is told to an orchestrator of such a session: what is down there is coming back.
  resuming: (session: string) => boolean;
  // Whether a token limit keeps this model from starting.
  blocked: (model: string | null, harness: string | null) => boolean;
  changed: () => void;
  log: (line: string) => void;
}

/**
 * Wakes the orchestrators of the sessions open here when their job needs judgement, and starts
 * them a few at a time. What they have to read is in Carnet.
 */
export class Leaders {
  // Restarted once, until a turn of it ends well.
  private readonly restarted = new Set<number>();
  // What the turn under way has read: a wake, or nothing but a question.
  private readonly woken = new Set<number>();
  private readonly questioned = new Set<number>();
  // The lines of the wake under way, as sent.
  private readonly read = new Map<number, Map<number, string>>();
  // Waiting for a slot, starting, or with a wake on its way to the runner.
  private readonly busy = new Set<number>();
  private free = START_SLOTS;
  private readonly line: (() => void)[] = [];
  private stopping = false;
  // What was closed or decided since its last judging turn is left to the next one.
  private readonly judged = new Map<number, string>();
  private readonly since = new Date().toISOString();

  constructor(private readonly options: LeadersOptions) {}

  /** The orchestrator a wake key stands for. */
  static keyed(key: string): number | undefined {
    return key.startsWith(KEY) ? Number(key.slice(KEY.length)) : undefined;
  }

  /** Nothing starts or is woken from now on: what waits for a slot never gets one. */
  stop(): void {
    this.stopping = true;
    this.line.length = 0;
  }

  run(session: string): void {
    const { store, agents, wakes, isOpen, log } = this.options;
    if (this.stopping || !isOpen(session) || this.options.resuming(session)) return;
    const carnet = store.forSession(session);
    if (!runsAgents(carnet, session)) return;
    for (const lead of sessionLeaders(carnet, session)) {
      try {
        if (leadStays(lead)) continue;
        if (lead.stopped) this.reopen(carnet, lead.id);
        if (this.busy.has(lead.id) || this.options.blocked(lead.model, lead.harness)) continue;
        // What a token limit kept it from reading.
        if (!agents.atWork(lead.id)) agents.recover(session, lead.id);
        if (!agents.atWork(lead.id)) noteJobReady(carnet, session, lead.job!);
        if (!lead.harnessRef) {
          if (!agents.runs(lead.id)) void this.launch(lead.id);
        } else if (!agents.atWork(lead.id) && leadWake(carnet, lead)) {
          wakes.add(`${KEY}${lead.id}`, 0);
        }
      } catch (error) {
        log(`orchestrator ${lead.name} not run: ${(error as Error).message}`);
      }
    }
  }

  /** Starts one that has no conversation yet. */
  launch(id: number): Promise<void> {
    return this.once(id, async () => {
      const found = this.due(id);
      if (found && !this.options.blocked(found.lead.model, found.lead.harness))
        await this.options.agents.begin(id);
    });
  }

  /** Runs a start of it through the slots. */
  start(id: number, run: () => Promise<void>): Promise<void> {
    return this.once(id, run);
  }

  wake(id: number): void {
    if (this.stopping) return;
    this.options.wakes.settle(`${KEY}${id}`);
    if (!this.options.agents.atWork(id)) void this.once(id, () => this.deliver(id));
  }

  /** Sends it a question; false when it cannot be asked now. */
  ask(id: number, text: string): boolean {
    const found = this.stopping ? undefined : this.due(id);
    if (!found?.lead.harnessRef || this.options.blocked(found.lead.model, found.lead.harness))
      return false;
    if (this.options.resuming(found.lead.session)) return false;
    const { agents, log } = this.options;
    if (found.lead.stopped) this.reopen(found.carnet, id);
    const onRead = () => {
      if (!this.woken.has(id)) this.questioned.add(id);
    };
    const send = () =>
      agents.send(id, { id: randomUUID(), text }, { silent: true, automatic: true, onRead });
    void (agents.hasProcess(id) ? send() : this.slot(id, send)).catch((error: Error) => {
      log(`orchestrator ${found.lead.name} not asked: ${error.message}`);
      this.failed(found.lead);
    });
    return true;
  }

  /** Its turn was cut short: what it read stays to be told. */
  cut(id: number): void {
    this.woken.delete(id);
    this.questioned.delete(id);
    this.read.delete(id);
  }

  turnEnded(carnet: Carnet, lead: Agent): void {
    this.restarted.delete(lead.id);
    this.woken.delete(lead.id);
    // A turn that only answered a question has not judged what an earlier one left.
    if (this.questioned.delete(lead.id)) return;
    const { agents, log } = this.options;
    const atWork = (id: number) => agents.atWork(id);
    const since = this.judged.get(lead.id) ?? this.since;
    this.judged.set(lead.id, new Date().toISOString());
    const effects = leadDealtWith(carnet, lead, this.read.get(lead.id), atWork, since);
    this.read.delete(lead.id);
    for (const effect of effects) {
      if (effect.type !== 'close') continue;
      void agents
        .close(effect.agent)
        .catch((error: Error) =>
          log(`orchestrator ${lead.name}: a read report not closed: ${error.message}`),
        );
    }
  }

  /** Its turn or its process failed: restarted once, then left stopped for the human. */
  failed(agent: Agent): void {
    if (this.stopping) return;
    const carnet = this.options.store.forSession(agent.session);
    const lead = carnet.agents.byId(agent.id);
    if (!lead || lead.status === 'closed' || leadStays(lead)) return;
    this.woken.delete(lead.id);
    this.questioned.delete(lead.id);
    if (!this.restarted.has(lead.id)) {
      this.restarted.add(lead.id);
      this.reopen(carnet, lead.id);
      this.options.log(`orchestrator ${lead.name} failed: restarted once`);
    } else {
      moveLead(carnet, lead.id, { to: 'fail' });
      this.options.log(`orchestrator ${lead.name} stopped: it failed twice`);
    }
    this.options.changed();
  }

  private reopen(carnet: Carnet, id: number): void {
    moveLead(carnet, id, { to: 'reopen' }, (other) => this.options.agents.comingBack(other));
  }

  // The one that may run now, with its workspace.
  private due(id: number): { carnet: Carnet; lead: Agent } | undefined {
    const { store, isOpen } = this.options;
    const found = store.workspace(null).agents.byId(id);
    if (!found || !isOpen(found.session)) return undefined;
    const carnet = store.forSession(found.session);
    const lead = sessionLeaders(carnet, found.session).find((agent) => agent.id === id);
    return lead && !leadStays(lead) ? { carnet, lead } : undefined;
  }

  // One start or wake of it at a time; one that needs a process also takes a slot.
  private async once(id: number, run: () => Promise<void>): Promise<void> {
    if (this.stopping || this.busy.has(id)) return;
    this.busy.add(id);
    try {
      if (this.options.agents.hasProcess(id)) await run();
      else await this.slot(id, run);
    } catch (error) {
      this.options.log(`orchestrator ${id} not run: ${(error as Error).message}`);
    } finally {
      this.busy.delete(id);
    }
  }

  private async slot(id: number, run: () => Promise<void>): Promise<void> {
    if (this.free === 0) await new Promise<void>((resolve) => this.line.push(resolve));
    else this.free -= 1;
    try {
      await run();
      await this.options.agents.booted(id);
    } finally {
      const next = this.line.shift();
      if (next) next();
      else this.free += 1;
    }
  }

  private async deliver(id: number): Promise<void> {
    const { agents, log } = this.options;
    const found = this.due(id);
    if (!found || agents.atWork(id) || this.options.blocked(found.lead.model, found.lead.harness))
      return;
    if (this.options.resuming(found.lead.session)) return;
    const { carnet, lead } = found;
    const due = leadWake(carnet, lead);
    if (!due) return;
    try {
      await agents.send(
        id,
        { id: randomUUID(), text: due.text, compact: 'orchestrator' },
        {
          silent: true,
          automatic: true,
          // Delivered once it has read them, so a runner that dies first is told again.
          onRead: () => {
            this.woken.add(id);
            this.questioned.delete(id);
            if (carnet.agents.byId(id)?.status === 'closed') return;
            carnet.mainContext.deliver(lead.session, 'lead', due.ids);
            this.read.set(id, new Map(due.read));
          },
        },
      );
    } catch (error) {
      log(`orchestrator ${lead.name} not woken: ${(error as Error).message}`);
      this.failed(lead);
    }
  }
}
