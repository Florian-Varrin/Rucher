import {
  type AgentEffect,
  type Carnet,
  type CarnetStore,
  commitAsk,
  commitsBySetting,
  commitDue,
  commitOf,
  jobDoneStamp,
  jobWorkChangedText,
  commitUnsaid,
  type CommitResult,
  dropJobPatches,
  holdJobDone,
  permissionFor,
  jobCommitFailed,
  type ApplyEngine,
  type JobDoneRequest,
  type JobEnd,
  jobDoneNotice,
  jobEndBlocks,
  jobEnded,
  jobMissingText,
  permissionWithdrawn,
  settingWithdrawn,
  type JobPoint,
  requireSteps,
  uncommittedApplies,
} from '@rucher/core';
import { type JobDoneRefusal, RucherError } from '@rucher/protocol';

export interface JobEndsOptions {
  // Refuses a session that does not apply through the server.
  applying: (
    reference: string,
    method: string,
  ) => { carnet: Carnet; session: string; engine: ApplyEngine };
  atWork: (agent: number) => boolean;
  carryOut: (effects: readonly AgentEffect[]) => Promise<void>;
  notDone: (result: Exclude<CommitResult, { done: true }>) => RucherError;
  notify: (notice: { session: string; title: string; body: string }) => void;
  // An end started or finished: what is offered of it changed with no write of Carnet.
  changed: (session: string) => void;
  log: (line: string) => void;
}

export type JobDone = JobEnd & { committed: string[] };

interface Ended {
  session: string;
  job: number;
}

/**
 * Takes a job to its end: what is left of its check or commits, then the record. Every step of it
 * reads Carnet again, so a call cut anywhere is made again.
 */
export function jobEnds(options: JobEndsOptions) {
  const running = new Map<
    string,
    { commit: boolean | undefined; commits: boolean; done: Promise<JobDone> }
  >();
  // Ends a server that stopped had recorded and not told.
  const untold: (Ended & { carnet: Carnet })[] = [];

  const refused = (message: string, data: JobDoneRefusal) =>
    new RucherError('INVALID_STATUS', message, undefined, { ...data });

  // Marked first: a server cut here tells it never rather than twice.
  const tell = (carnet: Carnet, { session, job }: Ended) => {
    carnet.events.log(session, { type: 'job_notified', payload: { job } });
    const { title } = carnet.jobs.require(session, job);
    options.notify({ session, ...jobDoneNotice(job, title) });
  };

  async function cleanUp(carnet: Carnet, engine: ApplyEngine, { session, job }: Ended) {
    try {
      await engine.dropReviewRefs(session, job);
      dropJobPatches(carnet, session, job);
    } catch (error) {
      options.log(`what job ${job} kept for its reviews stays: ${(error as Error).message}`);
    }
  }

  async function end(reference: string, request: JobDoneRequest): Promise<JobDone> {
    const { carnet, session, engine } = options.applying(reference, 'job.done');
    const { job, summary } = request;
    requireSteps(carnet, session, job);
    const commit = commitOf(carnet, session, job, request.commit);
    const over = () =>
      jobEnded(carnet, session, job) && !(commit && commitDue(carnet, session, job));
    let committed: string[] = [];
    let kept: string[] = [];
    const stamp = () => jobDoneStamp(carnet, session, job);
    const refuse = (missing: JobPoint[]) => {
      if (!missing.length) return;
      const text = jobMissingText(
        job,
        missing.map((point) => point.text),
      );
      const shown = missing.map(({ client, agent }) => ({
        text: client,
        ...(agent ? { agent } : {}),
      }));
      throw refused(text, { missing: shown, stamp: stamp() });
    };
    if (!over()) {
      const missing = () => jobEndBlocks(carnet, session, job, commit);
      refuse(missing());
      const unsaid = commit === undefined ? commitUnsaid(carnet, session, job) : undefined;
      if (unsaid) throw refused(unsaid, { ask: commitAsk(carnet, session, job)!, stamp: stamp() });
      // Nothing is committed that the user was not shown.
      const shown = request.stamp;
      if (commit && shown !== undefined && commitDue(carnet, session, job) && shown !== stamp()) {
        const ask = commitAsk(carnet, session, job)!;
        throw refused(jobWorkChangedText(job), { ask, stamp: stamp() });
      }
      const ids = uncommittedApplies(carnet, session, job).map(({ id }) => id);
      if (ids.length) {
        let withdrawn: string | undefined;
        // The check before it takes minutes, in which the user may take it back.
        const beforeCommit = () => {
          if (request.permitted && !permissionFor(carnet, session, job, 'commit')) {
            withdrawn = permissionWithdrawn;
          } else if (request.bySetting && !commitsBySetting(carnet)) {
            withdrawn = settingWithdrawn;
          } else return;
          throw new RucherError('APPLY_STATE', withdrawn);
        };
        const result = await engine
          .commit(session, {
            ids,
            checkOnly: !commit,
            ...(commit
              ? {
                  waits: {
                    permitted: !!request.permitted,
                    bySetting: request.bySetting,
                    words: request.permitted ? undefined : request.words,
                  },
                }
              : {}),
            ...(request.permitted || request.bySetting ? { beforeCommit } : {}),
          })
          .catch((error: unknown) => {
            if (!withdrawn) throw error;
            const waits = holdJobDone(carnet, session, { job, summary }, request.caller);
            throw new RucherError('APPLY_STATE', [withdrawn, waits].filter(Boolean).join(' '));
          });
        if (!result.done) {
          refuse([jobCommitFailed(options.notDone(result).message, !!result.waiting)]);
        } else {
          committed = [...new Set(result.entries.map(({ agent }) => agent))];
          kept = result.kept;
          await options.carryOut(result.effects);
        }
      }
      refuse(missing());
    }
    const ended = carnet.jobs.end(session, { job, summary, commit, committed, kept });
    // One in a turn stops at its end, once it has read the answer.
    await options.carryOut(
      ended.closed
        .filter((agent) => !options.atWork(agent))
        .map((agent) => ({ type: 'close' as const, agent })),
    );
    if (ended.first) tell(carnet, { session, job });
    await cleanUp(carnet, engine, { session, job });
    return { ...ended, committed };
  }

  async function done(reference: string, request: JobDoneRequest): Promise<JobDone> {
    const { carnet, session } = options.applying(reference, 'job.done');
    const key = `${session}:${request.job}`;
    const known = running.get(key);
    if (known) {
      if (known.commit === request.commit) {
        return known.done.then((first) => ({ ...first, first: false, committed: [] }));
      }
      // It asks for something else: its turn comes after.
      await known.done.catch(() => undefined);
      return done(reference, request);
    }
    const commits =
      commitOf(carnet, session, request.job, request.commit) === true &&
      commitDue(carnet, session, request.job);
    const run = end(reference, request).finally(() => {
      running.delete(key);
      options.changed(session);
    });
    running.set(key, { commit: request.commit, commits, done: run });
    options.changed(session);
    return run;
  }

  return {
    done,
    underWay: (session: string, job: number): { commits: boolean } | undefined =>
      running.get(`${session}:${job}`),
    // Finishes what a server that stopped left of the ends it recorded.
    recover(store: CarnetStore, engine: ApplyEngine): void {
      for (const { session, job, notified } of store.workspace(null).events.jobEnds()) {
        try {
          const carnet = store.forSession(session);
          if (!notified) untold.push({ carnet, session, job });
          // A job taken up again keeps what its reviews read.
          if (jobEnded(carnet, session, job)) void cleanUp(carnet, engine, { session, job });
        } catch (error) {
          options.log(`end of job ${job} left as is: ${(error as Error).message}`);
        }
      }
    },
    // Once a client can hear them.
    tellUntold(): void {
      for (const { carnet, ...ended } of untold.splice(0)) tell(carnet, ended);
    },
  };
}
