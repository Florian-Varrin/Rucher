import type {
  ApplyChoice,
  ApplyEntry,
  ApplyRepo,
  MethodName,
  MethodParams,
  MethodResult,
  RequestOptions,
} from '@rucher/protocol';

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

export interface AppliesState {
  // The session `repos` was read for: its workspace's repos.
  session: string | null;
  repos: ApplyRepo[];
  // By `session/gesture`.
  running: string[];
  // By session, until dismissed.
  reports: Record<string, ApplyReport[]>;
}

type Request = <M extends MethodName>(
  method: M,
  params: MethodParams<M>,
  options?: RequestOptions,
) => Promise<MethodResult<M>>;

export interface Applies {
  read(session: string | null): Promise<void>;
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

export function createApplies(
  applies: AppliesState,
  request: Request,
  refresh: () => Promise<void>,
): Applies {
  let reads = 0;

  function dismiss(session: string, key: string): void {
    const left = (applies.reports[session] ?? []).filter((report) => report.key !== key);
    applies.reports[session] = left;
  }

  async function run(
    session: string,
    key: string,
    title: string,
    call: () => Promise<string[] | void>,
  ): Promise<void> {
    const mark = `${session}/${key}`;
    if (applies.running.includes(mark)) return;
    applies.running.push(mark);
    let lines: string[];
    try {
      lines = (await call()) ?? [];
    } catch (error) {
      lines = (error as Error).message.split('\n');
    }
    dismiss(session, key);
    if (lines.length > 0) applies.reports[session]!.push({ key, title, lines });
    try {
      await refresh();
    } catch {
      // The connection is gone, which the app says.
    }
    applies.running = applies.running.filter((one) => one !== mark);
  }

  return {
    dismiss,
    commit(session, entry, byHand) {
      const title = entry ? `Commit ${entry.agent}` : 'Commit all';
      return run(session, gestureKey('commit', entry), title, async () => {
        const params = entry
          ? { session: entry.session, id: entry.id, ...(byHand ? { byHand } : {}) }
          : { session };
        return (await request('apply.commit', params, GESTURE)).kept;
      });
    },
    unapply(session, entry, ids) {
      return run(session, gestureKey('unapply', entry), `Unapply ${entry.agent}`, async () => {
        const { session: owner, agent } = entry;
        for (const id of ids ?? [undefined]) {
          const params = { session: owner, agent, ...(id === undefined ? {} : { id }) };
          await request('apply.unapply', params, GESTURE);
        }
      });
    },
    resolve(session, entry, choice) {
      return run(session, gestureKey('resolve', entry), `Apply of ${entry.agent}`, async () => {
        const { session: owner, agent, id } = entry;
        await request('apply.resolve', { session: owner, agent, id, choice }, GESTURE);
      });
    },
    async read(session) {
      const read = ++reads;
      if (!session) return;
      try {
        const { repos } = await request('apply.status', { session });
        if (read !== reads) return;
        applies.session = session;
        applies.repos = repos;
      } catch {
        // A lost connection keeps what was last read; the next read follows the reconnection.
      }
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
