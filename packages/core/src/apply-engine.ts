import { RucherError } from '@rucher/protocol';
import type { ApplyBlock, ApplyCause, ApplyEntry, ApplyRepo } from '@rucher/protocol';
import { type Agent, deliverOf, type ProviderData, skipsApply } from '@rucher/carnet';
import { runAsync } from '@rucher/system';
import {
  type ApplyProvider,
  ApplyRefusal,
  ApplyUntouched,
  type PreparedRepo,
} from './apply-provider.ts';
import type { Carnet } from './carnet.ts';
import { resolvedConfig } from './config.ts';
import { applyProvider } from './domains.ts';
import { copyRefusal, outsideCopy, refuseOutsideCopy } from './data-home.ts';
import type { CarnetStore } from './store.ts';

export interface ApplyEngineOptions {
  // What git and `apply.check` run with.
  env: NodeJS.ProcessEnv;
  log?: ((line: string) => void) | undefined;
  changed?: ((session: string, repo: ApplyRepo) => void) | undefined;
  blocked?:
    | ((session: string, agent: string, id: number, blocked: ApplyBlock[]) => void)
    | undefined;
}

// `busy`: another write holds a repo.
export type RevertResult = { done: true } | { done: false; busy?: true; blocked?: ApplyBlock[] };

const ATTEMPTS = 3;
const CHECK_LINES = 40;

interface Part extends PreparedRepo {
  repo: string;
}

// `check` holds the repo until the choice: the changes are still in it.
type Phase = 'writing' | 'check';

interface Failure {
  blocked: ApplyBlock[];
  // The repos still holding what the write could not take back.
  left: string[];
  // The target changed under the write, which was taken back: it can start again.
  again?: boolean;
}

const block = (
  repo: string,
  cause: ApplyCause,
  lines: string[],
  files: string[] = [],
): ApplyBlock => ({ repo, cause, files, lines });

const messageLines = (error: unknown) =>
  error instanceof ApplyRefusal ? error.lines : [(error as Error).message];

const refusal = (repo: string, error: unknown) =>
  block(repo, 'target', messageLines(error), error instanceof ApplyRefusal ? error.files : []);

const leftLines = (repo: string, left: string[]) => [
  `These files of ${repo} could not be put back, or changed since: check them`,
  ...left,
];

const tagOf = (id: number) => `${id}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Applies one agent's work to its target, all of it or nothing. No database transaction is open
 * while the provider or the check runs.
 */
export class ApplyEngine {
  private readonly provider: ApplyProvider;
  private readonly stopping = new AbortController();
  private readonly running = new Set<Promise<unknown>>();
  private readonly reverting = new Set<number>();

  constructor(
    private readonly store: CarnetStore,
    private readonly options: ApplyEngineOptions,
  ) {
    this.provider = applyProvider(options.env);
  }

  /** Queues the agents as one ordered list. */
  async enqueue(session: string, names: readonly string[]): Promise<ApplyEntry[]> {
    const carnet = this.store.forSession(session);
    const agents = [];
    for (const name of names) {
      const agent = carnet.agents.require(session, name);
      const target = deliverOf(agent)?.target ?? 'main';
      if (!agent.isolatedSpace || skipsApply(agent) || target !== 'main') {
        throw new RucherError(
          'APPLY_STATE',
          `${name} has nothing that goes into the main checkout`,
        );
      }
      refuseOutsideCopy(copyRefusal(carnet, agent));
      const repos = await this.reposOf(carnet, agent);
      refuseOutsideCopy(this.outside(carnet, agent, repos));
      agents.push({ agentId: agent.id, repos });
    }
    const entries = carnet.applies.enqueue(agents);
    for (const entry of entries) this.tell(carnet, entry);
    return entries;
  }

  /** The next apply that can go, or nothing to do. */
  async runNext(): Promise<ApplyEntry | undefined> {
    const next = this.carnet().applies.next();
    return next && this.run(next.id);
  }

  /** Undefined when it cannot go now, and stays queued. */
  run(id: number): Promise<ApplyEntry | undefined> {
    return this.track(async () => {
      const entry = this.carnet().applies.get(id);
      if (this.stopping.signal.aborted || entry?.state !== 'queued') return undefined;
      const carnet = this.store.forSession(entry.session);
      if (!this.handedIn(carnet, id)) return undefined;
      const repos = entry.repos.map(({ repo }) => repo);
      if (!carnet.applies.lock({ repos, operation: 'apply', applyId: id })) return undefined;
      this.tell(carnet, entry);
      try {
        await this.attempt(carnet, entry);
      } catch (error) {
        this.fail(carnet, entry, error);
      }
      const done = carnet.applies.get(id)!;
      this.tell(carnet, done);
      if (done.state === 'blocked') {
        this.options.blocked?.(done.session, done.agent, done.id, done.blocked!);
      }
      return done;
    });
  }

  /**
   * Takes what an apply wrote back out of the repos, keeping what changed since. A revert left half
   * way keeps the repos locked, and the next one finishes it.
   */
  revert(id: number): Promise<RevertResult> {
    return this.track(async () => {
      if (this.reverting.has(id)) return { done: false, busy: true };
      this.reverting.add(id);
      try {
        return await this.revertOne(id);
      } finally {
        this.reverting.delete(id);
      }
    });
  }

  private async revertOne(id: number): Promise<RevertResult> {
    const carnet = this.carnetOf(id);
    const written = this.kept(carnet, id).filter(({ data }) => data.written);
    if (!written.length) return { done: true };
    const repos = written.map(({ repo }) => repo);
    const refused = this.refusedFor(carnet, id, repos);
    if (refused) {
      return { done: false, blocked: repos.map((repo) => block(repo, 'target', [refused])) };
    }
    const stuck = carnet.applies
      .locks()
      .filter((lock) => lock.applyId === id && lock.operation === 'unapply');
    const cut = stuck.flatMap(({ repo, writingAt, providerData }) =>
      writingAt === null ? [] : [{ repo, data: providerData!, files: [] }],
    );
    if (stuck.length) {
      const { left, broken } = await this.restore(cut);
      if (broken) return { done: false, blocked: left };
    } else if (!carnet.applies.lock({ repos, operation: 'unapply', applyId: id })) {
      return { done: false, busy: true };
    }
    const tag = tagOf(id);
    const parts: Part[] = [];
    // A repo left half way stays locked, with what was kept for it.
    let held = stuck.length > 0;
    try {
      const blocked: ApplyBlock[] = [];
      for (const { repo, data } of written) {
        try {
          const part = await this.provider.prepareRevert(repo, data, `${tag}-undo`);
          parts.push({ repo, ...part });
          const conflict = part.conflict;
          if (conflict) blocked.push(block(repo, 'conflict', conflict.lines, conflict.files));
        } catch (error) {
          blocked.push(refusal(repo, error));
        }
      }
      if (!blocked.length) {
        for (const { repo, data } of parts) {
          if (await this.provider.moved(repo, data)) {
            blocked.push(block(repo, 'target', [`${repo} changed meanwhile: try again`]));
          }
        }
      }
      if (blocked.length) return { done: false, blocked };
      const failure = await this.write(carnet, parts);
      if (failure) {
        held ||= failure.left.length > 0;
        return { done: false, blocked: failure.blocked };
      }
      carnet.applies.settleRevert(
        id,
        written.map(({ repo, data }) => ({ repo, providerData: { ...data, written: false } })),
      );
      held = false;
      return { done: true };
    } finally {
      if (!held) {
        carnet.applies.release(repos);
        await this.discard([...parts, ...cut]);
      }
      const entry = carnet.applies.get(id);
      if (entry) this.tell(carnet, entry);
    }
  }

  // Takes back unfinished writes, one repo's failure leaving the others to be done.
  private async restore(writes: readonly { repo: string; data: ProviderData; files: string[] }[]) {
    const left: ApplyBlock[] = [];
    const rebuilt = new Map<string, string[]>();
    let broken = false;
    for (const { repo, data, files } of writes) {
      try {
        const restored = await this.provider.restore(repo, data);
        if (restored.rebuilt.length) {
          const lines = [
            `Put back in ${repo}, as they were missing or cut short:`,
            ...restored.rebuilt,
          ];
          rebuilt.set(repo, lines);
          this.options.log?.(lines.join(' '));
        }
        if (restored.left.length) {
          left.push(block(repo, 'check', leftLines(repo, restored.left), restored.left));
        }
      } catch (error) {
        broken = true;
        const lines = [...leftLines(repo, files), ...messageLines(error)];
        left.push(block(repo, 'check', lines, files));
      }
    }
    return { left, rebuilt, broken };
  }

  // What a failed or cut apply left in these repos can then be reverted.
  private recordLeft(carnet: Carnet, id: number, repos: readonly string[]): void {
    for (const repo of repos) {
      const data = carnet.applies.providerData(id, repo);
      if (data) carnet.applies.record(id, repo, { providerData: { ...data, written: true } });
    }
  }

  /**
   * Queues again an apply sent back to its agent, or refused by its repo: the next attempt starts
   * from a new snapshot.
   */
  again(id: number): Promise<ApplyEntry> {
    return this.track(async () => {
      const carnet = this.carnetOf(id);
      const entry = carnet.applies.get(id)!;
      const agentId = carnet.applies.agentId(id)!;
      const targets = entry.repos.map(({ repo }) => repo);
      refuseOutsideCopy(this.refusedFor(carnet, id, targets));
      const repos =
        entry.state === 'sent-back'
          ? await this.reposOf(carnet, carnet.agents.byId(agentId)!)
          : undefined;
      const kept = this.kept(carnet, id);
      const queued = carnet.applies.move(id, 'queued', { repos });
      await this.discard(kept);
      this.tell(carnet, queued);
      return queued;
    });
  }

  /** Puts the conflict of an apply in its agent's space, which starts from the snapshot then. */
  handBack(id: number): Promise<void> {
    return this.track(async () => {
      const carnet = this.carnetOf(id);
      const agentId = carnet.applies.agentId(id)!;
      const kept = this.kept(carnet, id);
      const targets = kept.map(({ repo }) => repo);
      refuseOutsideCopy(this.refusedFor(carnet, id, targets));
      for (const { repo, data } of kept) {
        if (!data.conflict) continue;
        const agent = carnet.agents.byId(agentId)!;
        carnet.agents.setProviderData(agentId, await this.provider.handBack(agent, repo, data));
      }
    });
  }

  /** Drops what an apply keeps in its repos, once nothing will be done with it again. */
  release(id: number): Promise<void> {
    return this.track(async () => {
      const carnet = this.carnetOf(id);
      const kept = this.kept(carnet, id);
      const targets = kept.map(({ repo }) => repo);
      // What is kept in a repo outside a copy belongs to the real data.
      if (!this.refusedFor(carnet, id, targets)) await this.discard(kept);
    });
  }

  /** At start: takes back what a dead process was writing, then frees its locks. */
  async recover(): Promise<void> {
    const carnet = this.carnet();
    const byApply = new Map<number | null, ReturnType<Carnet['applies']['locks']>>();
    for (const lock of carnet.applies.locks()) {
      byApply.set(lock.applyId, [...(byApply.get(lock.applyId) ?? []), lock]);
    }
    for (const [id, locks] of byApply) {
      try {
        // A commit's locks are not this engine's.
        if (id === null || locks[0]!.operation === 'commit') continue;
        const targets = locks.map(({ repo }) => repo);
        const refused = this.refusedFor(this.carnetOf(id), id, targets);
        if (refused) {
          this.options.log?.(`apply ${id} not recovered: ${refused}`);
          continue;
        }
        await this.recoverOne(id, locks);
      } catch (error) {
        this.options.log?.(`apply ${id} not recovered: ${(error as Error).message}`);
      }
    }
  }

  /** Stops the checks and waits for the writes under way. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await Promise.allSettled(this.running);
  }

  private track<T>(work: () => Promise<T>): Promise<T> {
    const done = work();
    this.running.add(done);
    void done.catch(() => undefined).finally(() => this.running.delete(done));
    return done;
  }

  // Why a copy must not apply this: the agent, or a checkout it writes to.
  private outside(carnet: Carnet, agent: Agent, repos: readonly string[]): string | undefined {
    let refusal = copyRefusal(carnet, agent);
    for (const repo of repos) refusal ??= outsideCopy(carnet, 'the checkout', repo);
    return refusal;
  }

  private refusedFor(carnet: Carnet, id: number, repos: readonly string[]): string | undefined {
    const agentId = carnet.applies.agentId(id);
    const agent = agentId === undefined ? undefined : carnet.agents.byId(agentId);
    return agent && this.outside(carnet, agent, repos);
  }

  // The applies table is read across workspaces.
  private carnet(): Carnet {
    return this.store.workspace(null);
  }

  private carnetOf(id: number): Carnet {
    const entry = this.carnet().applies.get(id);
    if (!entry) throw new RucherError('APPLY_STATE', `No apply ${id}`);
    return this.store.forSession(entry.session);
  }

  private kept(carnet: Carnet, id: number): { repo: string; data: ProviderData }[] {
    return (carnet.applies.get(id)?.repos ?? []).flatMap(({ repo }) => {
      const data = carnet.applies.providerData(id, repo);
      return data ? [{ repo, data }] : [];
    });
  }

  private async discard(parts: readonly { repo: string; data: ProviderData }[]): Promise<void> {
    for (const { repo, data } of parts) {
      await this.provider
        .discard(repo, data)
        .catch((error: Error) =>
          this.options.log?.(`apply refs kept in ${repo}: ${error.message}`),
        );
    }
  }

  private async reposOf(carnet: Carnet, agent: Agent): Promise<string[]> {
    try {
      return await this.provider.repos(carnet, agent);
    } catch (error) {
      if (error instanceof ApplyRefusal) throw new RucherError('APPLY_STATE', error.message);
      throw error;
    }
  }

  private tell(carnet: Carnet, entry: ApplyEntry): void {
    for (const { repo } of entry.repos) {
      this.options.changed?.(entry.session, carnet.applies.repo(repo));
    }
  }

  // The agent of the apply, while it has its work handed in and is not put back to it.
  private handedIn(carnet: Carnet, id: number): Agent | undefined {
    const agentId = carnet.applies.agentId(id);
    const agent = agentId === undefined ? undefined : carnet.agents.byId(agentId);
    return agent?.status === 'apply' && !agent.pendingStatus ? agent : undefined;
  }

  // Nothing is written when this is called, or a lock still says what is.
  private fail(carnet: Carnet, entry: ApplyEntry, error: unknown): void {
    this.options.log?.(`apply ${entry.id}: ${(error as Error).message}`);
    const writing = carnet.applies
      .locks()
      .some((lock) => lock.applyId === entry.id && lock.writingAt !== null);
    if (writing || carnet.applies.get(entry.id)?.state !== 'applying') return;
    carnet.applies.move(entry.id, 'blocked', {
      blocked: entry.repos.map(({ repo }) => refusal(repo, error)),
    });
  }

  private async attempt(carnet: Carnet, entry: ApplyEntry): Promise<void> {
    const { id } = entry;
    const repos = entry.repos.map(({ repo }) => repo);
    const refuse = (blocked: ApplyBlock[]) => carnet.applies.move(id, 'blocked', { blocked });
    const requeue = () => carnet.applies.move(id, 'queued');

    for (let attempt = 1; ; attempt += 1) {
      const agent = this.handedIn(carnet, id);
      if (!agent || this.stopping.signal.aborted) return void requeue();
      // Read before writing: with a broken config, the check would not be known.
      const check = resolvedConfig(this.options.env, carnet.workspace).values.get('apply.check') as
        | string
        | undefined;
      refuseOutsideCopy(this.outside(carnet, agent, repos));
      const found = await this.provider.repos(carnet, agent);
      if (found.join('\0') !== repos.join('\0')) {
        throw new ApplyRefusal(['Its worktrees are not those it was queued with: apply it again']);
      }

      const tag = tagOf(id);
      const parts: Part[] = [];
      const blocked: ApplyBlock[] = [];
      for (const repo of repos) {
        try {
          const part = await this.provider.prepare(carnet, agent, repo, tag);
          parts.push({ repo, ...part });
          const conflict = part.conflict;
          if (conflict) blocked.push(block(repo, 'conflict', conflict.lines, conflict.files));
        } catch (error) {
          blocked.push(refusal(repo, error));
        }
      }
      for (const { repo, files, data } of parts) {
        carnet.applies.record(id, repo, { files, providerData: data });
      }
      if (blocked.length) {
        // A conflict is kept for the choice; a refusal leaves nothing to come back to.
        if (blocked.every(({ cause }) => cause === 'target')) await this.discard(parts);
        return void refuse(blocked);
      }

      let failure: Failure | undefined;
      let moved = false;
      for (const { repo, data } of parts) moved ||= await this.provider.moved(repo, data);
      if (!moved) {
        if (!this.handedIn(carnet, id) || this.stopping.signal.aborted) {
          await this.discard(parts);
          return void requeue();
        }
        failure = await this.write(carnet, parts);
        if (!failure) return await this.finish(carnet, entry, parts, check);
      }
      if (failure) this.recordLeft(carnet, id, failure.left);
      if (failure && !failure.again) {
        if (failure.blocked.every(({ cause }) => cause === 'target')) await this.discard(parts);
        return void refuse(failure.blocked);
      }
      await this.discard(parts);
      if (attempt === ATTEMPTS) {
        throw new ApplyRefusal([`The target kept changing: tried ${ATTEMPTS} times`]);
      }
      // New locks, without the writing mark of what was taken back.
      requeue();
      if (!carnet.applies.lock({ repos, operation: 'apply', applyId: id })) return;
    }
  }

  private mark(carnet: Carnet, { repo, data }: Part, phase: Phase): void {
    const { before, after, refs } = data as Record<string, string>;
    carnet.applies.markWriting(repo, { before, after, refs, phase });
  }

  // Writes every part, or takes back what was written.
  private async write(carnet: Carnet, parts: readonly Part[]): Promise<Failure | undefined> {
    const writing = parts.filter((part) => !part.empty);
    for (const part of writing) this.mark(carnet, part, 'writing');
    const done: Part[] = [];
    for (const part of writing) {
      let wrote = false;
      try {
        await this.provider.write(part.repo, part.data);
        wrote = true;
        const differing = await this.provider.differing(part.repo, part.data);
        if (differing.length) {
          throw new ApplyRefusal(
            [`${part.repo} does not hold what was written`, ...differing],
            differing,
          );
        }
        done.push(part);
      } catch (error) {
        return this.takeBack(part, done, wrote, error);
      }
    }
    return undefined;
  }

  // `wrote`: the write of `failed` went through, so what differs from it may hold some of it.
  private async takeBack(
    failed: Part,
    done: Part[],
    wrote: boolean,
    error: unknown,
  ): Promise<Failure> {
    const left: ApplyBlock[] = [];
    const untouched = error instanceof ApplyUntouched;
    for (const part of untouched ? done : [failed, ...done]) {
      try {
        const restored = await this.provider.restore(part.repo, part.data);
        // With nothing of the failed write found, it never started: what differs is not its.
        if (part === failed && !wrote && !restored.reverted) continue;
        if (restored.left.length) {
          left.push(block(part.repo, 'check', leftLines(part.repo, restored.left), restored.left));
        }
      } catch (broken) {
        const lines = [...leftLines(part.repo, part.files), ...messageLines(broken)];
        left.push(block(part.repo, 'check', lines, part.files));
      }
    }
    // Any `target` cause would let the apply be tried again over what was left.
    if (left.length) {
      const blocked = left.map((one) => ({
        ...one,
        lines: [...messageLines(error), ...one.lines],
      }));
      return { blocked, left: left.map(({ repo }) => repo) };
    }
    if (wrote) {
      const { files } = refusal(failed.repo, error);
      return { blocked: [block(failed.repo, 'check', messageLines(error), files)], left: [] };
    }
    const again = await this.provider.moved(failed.repo, failed.data).catch(() => false);
    return { blocked: [refusal(failed.repo, error)], left: [], again };
  }

  private async finish(
    carnet: Carnet,
    entry: ApplyEntry,
    parts: readonly Part[],
    check: string | undefined,
  ): Promise<void> {
    const { id, session, agent } = entry;
    const written = parts.filter((part) => !part.empty);
    for (const { repo, data } of written) {
      carnet.applies.record(id, repo, { providerData: { ...data, written: true } });
    }
    if (check) {
      for (const part of written) this.mark(carnet, part, 'check');
      const failed: ApplyBlock[] = [];
      for (const { repo, files } of written) {
        const lines = await this.check(check, repo);
        if (lines) failed.push(block(repo, 'check', lines, files));
      }
      if (failed.length) return void carnet.applies.move(id, 'blocked', { blocked: failed });
    }
    carnet.applies.move(id, 'applied');
    if (carnet.agents.get(session, agent)?.status === 'apply') {
      carnet.agents.step(session, { name: agent, step: 'applied' });
    }
  }

  // What to show when it fails.
  private async check(command: string, repo: string): Promise<string[] | undefined> {
    const result = await runAsync(command, [], {
      cwd: repo,
      env: this.options.env,
      shell: true,
      signal: this.stopping.signal,
      keep: 16_000,
    });
    if (result.status === 0) return undefined;
    const said = `${result.stdout.toString('utf8')}\n${result.stderr.toString('utf8')}`
      .split('\n')
      .filter((line) => line.trim())
      .slice(-CHECK_LINES);
    const how = result.aborted
      ? 'was stopped with the server'
      : (result.error?.message ?? `failed with ${result.status ?? 'a signal'}`);
    return [`apply.check \`${command}\` ${how}`, ...said];
  }

  private async recoverOne(
    id: number,
    locks: ReturnType<Carnet['applies']['locks']>,
  ): Promise<void> {
    const carnet = this.carnetOf(id);
    const entry = carnet.applies.get(id)!;
    const repos = locks.map(({ repo }) => repo);
    const applying = locks[0]!.operation === 'apply' && entry.state === 'applying';
    const writing = locks.filter((lock) => lock.writingAt !== null);
    if (!writing.length) {
      if (applying) carnet.applies.move(id, 'queued');
      else carnet.applies.release(repos);
      return;
    }
    if (applying && writing.some((lock) => lock.providerData!.phase === 'check')) {
      carnet.applies.move(id, 'blocked', {
        blocked: writing.map(({ repo }) =>
          block(repo, 'check', ['The server stopped before apply.check ended']),
        ),
      });
      return;
    }
    const writes = writing.map(({ repo, providerData }) => ({
      repo,
      data: providerData!,
      files: entry.repos.find((one) => one.repo === repo)?.files ?? [],
    }));
    const { left, rebuilt } = await this.restore(writes);
    if (!applying) {
      // A revert cut short: with files left, the lock stays on a repo that is half way.
      if (left.length) return this.options.log?.(left.flatMap(({ lines }) => lines).join(', '));
      await this.discard(writes);
      carnet.applies.release(repos);
      return;
    }
    this.recordLeft(
      carnet,
      id,
      left.map(({ repo }) => repo),
    );
    const takenBack = 'The server stopped while writing: what it had written was taken back';
    const blocked = (
      left.length ? left : writing.map(({ repo }) => block(repo, 'target', [takenBack]))
    ).map((one) => ({ ...one, lines: [...one.lines, ...(rebuilt.get(one.repo) ?? [])] }));
    // A repo put back whole has no block of its own when another is left.
    for (const [repo, lines] of rebuilt) {
      if (!blocked.some((one) => one.repo === repo)) blocked[0]!.lines.push(...lines);
    }
    carnet.applies.move(id, 'blocked', { blocked });
  }
}
