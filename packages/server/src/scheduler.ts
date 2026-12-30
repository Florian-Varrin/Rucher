import {
  type AgentEffect,
  setStepAside,
  type Carnet,
  type CarnetStore,
  jobsReviewAhead,
  type PreparedTarget,
  readyHarnesses,
  runsAgents,
  startReadySteps,
  unstartedAgents,
  wantedTargets,
} from '@rucher/core';
import type { Effort, Harness } from '@rucher/protocol';
import type { Runners } from './runners.ts';

export interface SchedulerOptions {
  store: CarnetStore;
  runners: Runners;
  harness: Harness;
  run: (effects: readonly AgentEffect[]) => void;
  // A job has no review of the whole left to write.
  reviewsWritten: (session: string, job: number) => void;
  log: (line: string) => void;
}

// Past this, a target written for a step that did not start is written again.
const KEPT_MS = 60_000;

/**
 * Starts the steps of approved plans in the sessions open here. It keeps nothing: what there is to
 * start is read from Carnet each time.
 */
export class Scheduler {
  // Agents already sent to start, so one that fails to is not retried until the session reopens.
  private readonly tried = new Map<string, Set<number>>();

  // What a step would run on cannot be told apart without the harness's model list.
  private models: Promise<unknown> | 'read' | undefined;

  private readonly rereading = new Set<string>();

  // By session, then by job and step: what was written for a step not started yet.
  private readonly prepared = new Map<string, Map<string, PreparedTarget>>();
  private readonly preparing = new Map<string, Promise<void>>();
  private readonly ahead = new Map<string, number[]>();
  private readonly stopping = new AbortController();

  constructor(private readonly options: SchedulerOptions) {}

  // `reread`: the harnesses were just read for this run.
  run(session: string, reread = false): void {
    const { store, runners, harness, log } = this.options;
    if (this.stopping.signal.aborted) return;
    if (!runners.isOpen(session)) {
      this.tried.delete(session);
      this.forget(session);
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
    if (this.rereading.has(session)) return;
    // A step is not set aside for what may have changed since it was read.
    const stale =
      !reread && readyHarnesses(carnet, session).some((harness) => runners.unusableReason(harness));
    if (stale) {
      this.rereading.add(session);
      void runners.readModels().then(() => {
        this.rereading.delete(session);
        try {
          this.run(session, true);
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
    const prepared = this.prepared.get(session) ?? new Map<string, PreparedTarget>();
    this.prepared.set(session, prepared);
    this.drop(carnet, session, prepared);
    const started = startReadySteps(
      carnet,
      session,
      {
        models: runners.runtime.models?.(),
        efforts: (model: string) => harness.capabilities.effort(model) as Effort[],
        forkUnavailable: runners.forkUnavailable(carnet.sessions.require(session)),
        atWork: (agent) => runners.runtime.atWork?.(agent) === true,
        targets: (job, step) => {
          const key = `${job}:${step}`;
          const target = prepared.get(key);
          // Placed once: its files are gone from where they were written.
          return (
            target && {
              ...target,
              place: (agent: number) => {
                prepared.delete(key);
                target.place(agent);
              },
            }
          );
        },
      },
      log,
    );
    for (const effect of started) if ('agent' in effect) tried.add(effect.agent);
    effects.push(...started);
    if (effects.length) this.options.run(effects);
    this.prepare(carnet, session, prepared);
    const ahead = jobsReviewAhead(carnet, session);
    for (const job of this.ahead.get(session) ?? []) {
      if (!ahead.includes(job)) this.options.reviewsWritten(session, job);
    }
    this.ahead.set(session, ahead);
  }

  /** Ends what is being written and drops it. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await Promise.allSettled(this.preparing.values());
    for (const session of this.prepared.keys()) this.forget(session);
  }

  private forget(session: string): void {
    for (const target of this.prepared.get(session)?.values() ?? []) target.discard();
    this.prepared.delete(session);
  }

  // What is no longer wanted, was written from other applies, or waited long enough to be old.
  private drop(carnet: Carnet, session: string, prepared: Map<string, PreparedTarget>): void {
    if (!prepared.size) return;
    const wanted = new Map(
      wantedTargets(carnet, session).map((one) => [`${one.job}:${one.step}`, one.stamp]),
    );
    for (const [key, target] of prepared) {
      if (wanted.get(key) === target.stamp && Date.now() - target.at < KEPT_MS) continue;
      target.discard();
      prepared.delete(key);
    }
  }

  // Git runs here, out of any write; the step starts on the run that follows.
  private prepare(carnet: Carnet, session: string, prepared: Map<string, PreparedTarget>): void {
    for (const { job, step, prepare } of wantedTargets(carnet, session)) {
      const key = `${job}:${step}`;
      const flight = `${session}:${key}`;
      if (prepared.has(key) || this.preparing.has(flight)) continue;
      const done = prepare(this.stopping.signal)
        .then(
          (target) => {
            // The session may have closed meanwhile.
            if (this.stopping.signal.aborted || this.prepared.get(session) !== prepared)
              return target.discard();
            prepared.set(key, target);
          },
          (error: Error) => {
            if (!this.stopping.signal.aborted)
              setStepAside(carnet, session, job, step, error.message);
          },
        )
        .finally(() => this.preparing.delete(flight))
        .then(() => {
          if (!this.stopping.signal.aborted) this.run(session);
        })
        .catch((error: Error) => {
          this.options.log(`session ${session} step ${step} not prepared: ${error.message}`);
        });
      this.preparing.set(flight, done);
    }
  }
}
