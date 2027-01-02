import type {
  ApplyChoice,
  ApplyEntry,
  ApplyRepo,
  MethodName,
  MethodParams,
  MethodResult,
  RequestOptions,
} from '@rucher/protocol';
import { answered, type EarlyEffects, NOT_CONNECTED } from './early.ts';

export interface ApplyRow {
  entry: ApplyEntry;
  entries: ApplyEntry[];
  files: string[];
  unwritten: string[];
}

export interface ApplyReport {
  // The gesture it answers, replaced by the next answer to the same one.
  key: string;
  title: string;
  lines: string[];
}

// A gesture whose answer was lost, and the rows it was made on.
export interface Held {
  session: string;
  key: string;
  title: string;
  operation: NonNullable<ApplyRepo['lock']>['operation'];
  list: 'queue' | 'stack';
  // None: all the session has applied.
  ids?: readonly number[];
}

// A gesture not answered and read yet, and the row it was made on; none for all.
export interface Pending {
  session: string;
  title: string;
  id?: number;
}

export interface AppliesState {
  // The session `repos` was read for: its workspace's repos.
  session: string | null;
  repos: ApplyRepo[];
  // By session, until dismissed.
  reports: Record<string, ApplyReport[]>;
  // While the server is still at it; by subject.
  held: Record<string, Held>;
  // By subject.
  pending: Record<string, Pending>;
}

type Request = <M extends MethodName>(
  method: M,
  params: MethodParams<M>,
  options?: RequestOptions,
) => Promise<MethodResult<M>>;

export interface Applies {
  // False when the repos could not be renewed.
  read(session: string | null): Promise<boolean>;
  // `session` is the one in view, which keeps what came of it. Without an entry, all it has applied.
  commit(session: string, entry?: ApplyEntry, byHand?: boolean): Promise<void>;
  // All the agent has applied; `ids`, newest first, when its name alone would reach another's.
  unapply(session: string, entry: ApplyEntry, ids?: readonly number[]): Promise<void>;
  resolve(session: string, entry: ApplyEntry, choice: ApplyChoice): Promise<void>;
  dismiss(session: string, key: string): void;
}

// A commit runs the user's hooks.
const GESTURE = { timeoutMs: 10 * 60_000 };

export function gestureKey(kind: 'commit' | 'unapply' | 'resolve', entry?: ApplyEntry): string {
  return entry ? `${kind} ${entry.id}` : `${kind} all`;
}

export const applySubject = (session: string, key: string): string => `apply/${session}/${key}`;

const LOST = 'The answer was lost: the list shows what was done.';
const COMMITTED = 'Committed. The answer was lost: whether a push followed, and how, is not known.';

// Whether no row is drawn for what the gesture was made on.
export function rowGone(applies: AppliesState, { session, id }: Pending): boolean {
  if (applies.session !== session) return true;
  return !applies.repos.some(({ queue, stack }) =>
    id === undefined
      ? stack.some((entry) => entry.session === session && entry.commitsAll)
      : queue.some((entry) => entry.id === id) ||
        stackRows(stack).some((row) => row.entry.id === id),
  );
}

const RESOLVING: Record<ApplyChoice, string> = {
  'send-back': 'Sending back…',
  'apply-anyway': 'Applying…',
  retry: 'Retrying…',
  cancel: 'Cancelling…',
};

export function createApplies(
  applies: AppliesState,
  request: Request,
  early: EarlyEffects,
): Applies {
  let reads = 0;
  let newest: Promise<boolean>;

  async function readOnce(session: string | null, read: number): Promise<boolean> {
    if (!session) return true;
    try {
      const { repos } = await request('apply.status', { session });
      if (read !== reads) return true;
      applies.session = session;
      applies.repos = repos;
      settle();
    } catch {
      // What was last read stays.
      return false;
    }
    return true;
  }

  function listing({ list, ids, session }: Held): ApplyRepo[] {
    return applies.repos.filter((repo) =>
      repo[list].some((entry) =>
        ids ? ids.includes(entry.id) : entry.session === session && entry.commitsAll,
      ),
    );
  }

  function settle(): void {
    for (const [subject, one] of Object.entries(applies.held)) {
      if (one.session !== applies.session) continue;
      const rows = listing(one);
      // A push may follow a commit, and only its answer tells how it went.
      if (rows.length === 0) {
        if (one.operation === 'commit') report(one, [COMMITTED]);
        else dismiss(one.session, one.key);
      }
      if (!rows.some((repo) => repo.lock?.operation === one.operation))
        delete applies.held[subject];
    }
  }

  function dismiss(session: string, key: string): void {
    const left = (applies.reports[session] ?? []).filter((report) => report.key !== key);
    applies.reports[session] = left;
  }

  function report(
    { session, key, title }: Pick<Held, 'session' | 'key' | 'title'>,
    lines: string[],
  ): void {
    dismiss(session, key);
    if (lines.length > 0) applies.reports[session]!.push({ key, title, lines });
  }

  async function run(
    session: string,
    key: string,
    title: string,
    text: string,
    on: Pick<Held, 'operation' | 'list' | 'ids'>,
    id: number | undefined,
    call: () => Promise<string[] | void>,
  ): Promise<void> {
    const subject = applySubject(session, key);
    if (early.state[subject]?.effect || applies.held[subject]) return;
    const of = { session, key, title };
    if (!early.online()) return report(of, [NOT_CONNECTED]);
    applies.pending[subject] = { session, title, ...(id === undefined ? {} : { id }) };
    try {
      const sent = await early.send(subject, { type: 'works', text }, () => answered(call));
      if (sent.lost) {
        report(of, [LOST]);
        applies.held[subject] = { ...of, ...on };
        settle();
        return;
      }
      const { result, refusal } = sent.result;
      report(of, refusal ? refusal.message.split('\n') : (result ?? []));
      await sent.confirmed;
    } finally {
      delete applies.pending[subject];
    }
  }

  return {
    dismiss,
    commit(session, entry, byHand) {
      const title = entry ? `Commit ${entry.agent}` : 'Commit all';
      const on = {
        operation: 'commit',
        list: 'stack',
        ...(entry ? { ids: [entry.id] } : {}),
      } as const;
      return run(
        session,
        gestureKey('commit', entry),
        title,
        'Committing…',
        on,
        entry?.id,
        async () => {
          const params = entry
            ? { session: entry.session, id: entry.id, ...(byHand ? { byHand } : {}) }
            : { session };
          return (await request('apply.commit', params, GESTURE)).kept;
        },
      );
    },
    unapply(session, entry, ids) {
      const key = gestureKey('unapply', entry);
      const on = { operation: 'unapply', list: 'stack', ids: ids ?? [entry.id] } as const;
      return run(session, key, `Unapply ${entry.agent}`, 'Unapplying…', on, entry.id, async () => {
        const { session: owner, agent } = entry;
        for (const id of ids ?? [undefined]) {
          const params = { session: owner, agent, ...(id === undefined ? {} : { id }) };
          await request('apply.unapply', params, GESTURE);
        }
      });
    },
    resolve(session, entry, choice) {
      const key = gestureKey('resolve', entry);
      const on = { operation: 'apply', list: 'queue', ids: [entry.id] } as const;
      return run(
        session,
        key,
        `Apply of ${entry.agent}`,
        RESOLVING[choice],
        on,
        entry.id,
        async () => {
          const { session: owner, agent, id } = entry;
          await request('apply.resolve', { session: owner, agent, id, choice }, GESTURE);
        },
      );
    },
    read(session) {
      const read = ++reads;
      // A read passed by a later one ends with it.
      newest = readOnce(session, read).then((whole) => (read === reads ? whole : newest));
      return newest;
    },
  };
}

export function hasApplies({ lock, queue, stack }: ApplyRepo): boolean {
  return lock !== null || queue.length > 0 || stack.length > 0;
}

export function repoName(repo: string): string {
  return (
    repo
      .replace(/[/\\]+$/, '')
      .split(/[/\\]/)
      .at(-1) || repo
  );
}

export function repoLabel(repos: readonly ApplyRepo[], repo: string): string {
  return repos.find((one) => one.repo === repo)?.label ?? repoName(repo);
}

export function applyFiles(entry: ApplyEntry, nameOf = repoName): string[] {
  const many = entry.repos.length > 1;
  return entry.repos.flatMap(({ repo, files }) =>
    files.map((file) => (many ? `${nameOf(repo)}: ${file}` : file)),
  );
}

/** One per agent of a stack, as its latest apply shows it, with what all of them hold. */
export function stackRows(stack: readonly ApplyEntry[], nameOf = repoName): ApplyRow[] {
  const byAgent = new Map<string, ApplyEntry[]>();
  for (const entry of stack) {
    const key = `${entry.session} ${entry.owner ?? entry.agent}`;
    byAgent.set(key, [...(byAgent.get(key) ?? []), entry]);
  }
  return [...byAgent.values()].map((entries) => {
    const last = entries.at(-1)!;
    const flags = [...new Set(entries.flatMap((entry) => entry.flags ?? []))];
    const byHand = entries.some((entry) => entry.byHand);
    return {
      entry: { ...last, ...(flags.length ? { flags } : {}), ...(byHand ? { byHand } : {}) },
      entries,
      files: [...new Set(entries.flatMap((entry) => applyFiles(entry, nameOf)))],
      unwritten: [
        ...new Set(entries.flatMap((entry) => entry.repos.flatMap((one) => one.unwritten ?? []))),
      ],
    };
  });
}
