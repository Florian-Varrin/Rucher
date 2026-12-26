import {
  type AgentEffect,
  type CarnetStore,
  runsAgents,
  startReadySteps,
  unstartedAgents,
} from '@rucher/core';
import type { Effort, Harness } from '@rucher/protocol';
import type { Runners } from './runners.ts';

export interface SchedulerOptions {
  store: CarnetStore;
  runners: Runners;
  harness: Harness;
  run: (effects: readonly AgentEffect[]) => void;
  log: (line: string) => void;
}

/**
 * Starts the steps of approved plans in the sessions open here. It keeps nothing: what there is to
 * start is read from Carnet each time.
 */
export class Scheduler {
  // Agents already sent to start, so one that fails to is not retried until the session reopens.
  private readonly tried = new Map<string, Set<number>>();

  // What a step would run on cannot be told apart without the harness's model list.
  private models: Promise<unknown> | 'read' | undefined;

  constructor(private readonly options: SchedulerOptions) {}

  run(session: string): void {
    const { store, runners, harness, log } = this.options;
    if (!runners.isOpen(session)) {
      this.tried.delete(session);
      return;
    }
    const carnet = store.forSession(session);
    if (!runsAgents(carnet, session) || carnet.steps.planJobs(session).length === 0) return;
    if (this.models !== 'read') {
      this.models ??= runners.readModels();
      void this.models.then(() => {
        this.models = 'read';
        try {
          this.run(session);
        } catch (error) {
          log(`session ${session} steps not started: ${(error as Error).message}`);
        }
      });
      return;
    }
    const tried = this.tried.get(session) ?? new Set<number>();
    this.tried.set(session, tried);
    const effects: AgentEffect[] = [];
    for (const { agent, message } of unstartedAgents(carnet, session)) {
      if (tried.has(agent.id) || runners.agentStarting(agent.id)) continue;
      tried.add(agent.id);
      if (message === undefined) {
        // The conversation it was given never got a message: there is none to resume.
        if (agent.harnessRef) carnet.agents.setHarnessRef(agent.id, null);
        effects.push({ type: 'launch', agent: agent.id });
      } else effects.push({ type: 'wake', agent: agent.id, message });
    }
    const started = startReadySteps(
      carnet,
      session,
      {
        harness: harness.id,
        models: runners.runtime.models?.(),
        efforts: (model: string) => harness.capabilities.effort(model) as Effort[],
        forkUnavailable: runners.forkUnavailable(carnet.sessions.require(session)),
      },
      log,
    );
    for (const effect of started) if ('agent' in effect) tried.add(effect.agent);
    effects.push(...started);
    if (effects.length) this.options.run(effects);
  }
}
