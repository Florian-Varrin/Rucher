import {
  commitPushed,
  commitsNotPushed,
  pushFailed,
  pushNeedsYes,
  pushOwed,
  pushStopped,
  pushUnusual,
} from '@rucher/render';
import type { Followed, PushAsk, PushOutcome } from './apply-provider.ts';
import type { Carnet } from './carnet.ts';
import { holdPush, owePush, settleOwedPush, showOwedPush } from './gestures.ts';
import { permissionFor, permissionsFor } from './permissions.ts';

export interface MadeCommit {
  repo: string;
  ref: string;
  // What the commit added to the branch, newest first.
  hashes: string[];
  jobs: (number | null)[];
}

/** A push the user is asked about. */
export interface HeldPush {
  repo: string;
  ref: string;
  commit: string;
  job: number;
  // Absent once the user was shown what else goes with it.
  own?: string[] | undefined;
  to?: string | undefined;
  // A yes would send more, or elsewhere, than a plain `git push`.
  wary?: boolean | undefined;
  // Tells a question asked again from the one being answered.
  attempt: number;
}

/** A push to make for commits just made. */
export interface Owed {
  // Its record in the journal; none where there is nowhere to push.
  id?: number | undefined;
  held: HeldPush;
  // For each job, the permissions that covered the push when its commit was made.
  permissions: number[][];
}

export type Push = (repo: string, ask: PushAsk, cancel?: AbortSignal) => Promise<PushOutcome>;

const WATCH_MS = 500;

const permitted = (carnet: Carnet, session: string, jobs: readonly (number | null)[]) =>
  jobs.every((job) => permissionFor(carnet, session, job, 'push'));

const covering = (carnet: Carnet, session: string, jobs: readonly (number | null)[]) =>
  jobs.map((job) => permissionsFor(carnet, session, job, 'push').map(({ id }) => id));

// The commit may close its job, which ends the permission: only a cancel or an archive takes it back.
function stillPermitted(carnet: Carnet, session: string, permissions: readonly number[][]) {
  const all = carnet.permissions.list(session);
  const stands = (id: number) => {
    const found = all.find((one) => one.id === id);
    return !!found && found.ended !== 'cancelled' && found.ended !== 'archived';
  };
  return permissions.every((ids) => ids.some(stands));
}

/**
 * Keeps what is to be pushed of the commits just made, for the jobs whose permission names push.
 * With `underWay`, it is not asked while this process is at it.
 */
export async function owePushes(
  carnet: Carnet,
  session: string,
  made: readonly MadeCommit[],
  follows: (repo: string, ref: string) => Promise<Followed | undefined>,
  underWay: boolean,
): Promise<Owed[]> {
  const owed: Owed[] = [];
  for (const repo of new Set(made.map((one) => one.repo))) {
    const covered = made.filter((one) => one.repo === repo && permitted(carnet, session, one.jobs));
    const last = covered.at(-1);
    if (!last) continue;
    const permissions = covered.flatMap((one) => covering(carnet, session, one.jobs));
    const { ref } = last;
    const commit = last.hashes[0]!;
    const found = await follows(repo, ref);
    const held: HeldPush = {
      repo,
      ref,
      commit,
      job: last.jobs[0]!,
      // In one order, so that a question asked again after a crash is known as the same.
      own: covered.flatMap((one) => one.hashes).toSorted(),
      attempt: 0,
    };
    if (!found) {
      owed.push({ held, permissions });
      continue;
    }
    const record = { ...held, to: found.to, ...(found.unusual ? { wary: true } : {}) };
    const why = pushOwed(repo, found.to, found.unusual);
    const id = underWay
      ? owePush(carnet, session, record, why)
      : holdPush(carnet, session, record, why);
    owed.push({ id, held, permissions });
  }
  return owed;
}

interface Told {
  line?: string;
  asks?: string;
  to?: string | undefined;
  // The question lists what else would be sent.
  shown?: boolean;
  wary?: boolean;
}

/** The line saying what became of a push, and why the user is asked when it did not happen. */
function told(repo: string, outcome: PushOutcome): Told {
  switch (outcome.state) {
    case 'pushed':
      return { line: commitPushed(repo, outcome.to) };
    case 'there':
    case 'withdrawn':
      return {};
    case 'unfollowed':
      return { line: commitsNotPushed(repo, outcome.why) };
    case 'unusual':
      return { asks: pushUnusual(repo, outcome.to, outcome.why), to: outcome.to, wary: true };
    case 'others':
      return {
        asks: pushNeedsYes(repo, outcome.to, outcome.commits),
        to: outcome.to,
        shown: true,
        wary: true,
      };
    case 'refused':
      return {
        asks: pushFailed(repo, outcome.to ?? outcome.branch, outcome.lines),
        to: outcome.to,
      };
  }
}

function askPush(carnet: Carnet, session: string, held: HeldPush, answered: Told): void {
  const { asks, to, shown, wary } = answered;
  const again = {
    ...held,
    to,
    attempt: held.attempt + 1,
    ...(shown ? { own: undefined } : {}),
    ...(wary ? { wary } : {}),
  };
  holdPush(carnet, session, again, asks!);
}

/**
 * Makes the owed pushes and asks the user where that cannot be done. Answers the lines to add to what
 * the commit says.
 */
export async function pushMade(
  carnet: Carnet,
  session: string,
  owed: readonly Owed[],
  push: Push,
  stopping: () => boolean,
): Promise<string[]> {
  const lines: string[] = [];
  for (const { id, held, permissions } of owed) {
    const { repo, ref, commit, own } = held;
    const allowed = () => stillPermitted(carnet, session, permissions);
    let sending = false;
    let outcome: PushOutcome = { state: 'withdrawn' };
    if (allowed()) {
      const cancel = new AbortController();
      const watch = setInterval(() => {
        if (!allowed()) cancel.abort();
      }, WATCH_MS);
      const ask = { ref, commit, own, allowed: () => (sending = allowed()) };
      try {
        outcome = await push(repo, ask, cancel.signal);
      } finally {
        clearInterval(watch);
      }
    }
    const done = outcome.state === 'pushed' || outcome.state === 'there';
    // Left recorded: it is asked once a server is back.
    if (!done && stopping()) {
      if (id !== undefined) showOwedPush(session, id);
      continue;
    }
    if (!done && !allowed()) {
      if (sending) lines.push(pushStopped(repo, held.to ?? ref));
    } else {
      const answered = told(repo, outcome);
      if (answered.line) lines.push(answered.line);
      if (answered.asks) {
        askPush(carnet, session, held, answered);
        lines.push(answered.asks);
      }
    }
    if (id !== undefined) settleOwedPush(carnet, session, id);
  }
  return lines;
}

/** The push the user said yes to: what is under its commit goes with it. */
export async function pushAgreed(
  carnet: Carnet,
  session: string,
  held: HeldPush,
  push: Push,
): Promise<string> {
  const { repo, ref, commit, own, to } = held;
  const answered = told(repo, await push(repo, { ref, commit, own, to }));
  if (!answered.asks) return answered.line ?? '';
  askPush(carnet, session, held, answered);
  throw new Error(answered.asks);
}
