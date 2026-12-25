import type { Agent, ProviderData } from '@rucher/carnet';
import { realPath } from '@rucher/system';
import * as z from 'zod/v4';
import { type ApplyProvider, ApplyRefusal, type PreparedRepo } from '../apply-provider.ts';
import type { Carnet } from '../carnet.ts';
import { type Change, type Entry, Git } from './apply-git.ts';

const spaceSchema = z.object({
  path: z.string(),
  baseCommit: z.string().optional(),
  branch: z.string().optional(),
});
type Space = z.infer<typeof spaceSchema>;

// What the agent's data holds about its worktree, and about worktrees of other repos.
const agentSchema = z.looseObject({
  baseCommit: z.string().optional(),
  branch: z.string().optional(),
  spaces: z.array(spaceSchema).optional(),
});

const dataSchema = z.looseObject({
  // Commits of the repo before the write and after it, and of the agent's work.
  before: z.string(),
  after: z.string(),
  work: z.string().optional(),
  base: z.string().optional(),
  branch: z.string().optional(),
  space: z.string().optional(),
  // The folder of refs that keeps those commits.
  refs: z.string(),
});
type Data = z.infer<typeof dataSchema>;

const REF_NAMES = ['before', 'after', 'work'] as const;
const GITLINK = '160000';

const same = (a: Entry | undefined, b: Entry | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.mode === b.mode && a.oid === b.oid);

export function gitApplyProvider(env: NodeJS.ProcessEnv): ApplyProvider {
  const open = (path: string) => new Git(path, env);

  function spacesOf(agent: Agent): Space[] {
    if (!agent.isolatedSpace) throw new ApplyRefusal([`${agent.name} has no worktree`]);
    const data = agentSchema.parse(agent.providerData ?? {});
    const own = { path: agent.isolatedSpace, baseCommit: data.baseCommit, branch: data.branch };
    return [own, ...(data.spaces ?? [])];
  }

  // The top level of the workspace repo a worktree belongs to.
  async function targetOf(carnet: Carnet, space: string): Promise<string> {
    const common = await open(space).commonDirectory();
    const found = new Map<string, boolean>();
    for (const { path } of carnet.workspace?.repos ?? []) {
      let top: string;
      let main: boolean;
      try {
        const git = open(path);
        if (realPath(await git.commonDirectory()) !== realPath(common)) continue;
        top = realPath(await git.text(['rev-parse', '--show-toplevel']));
        const own = await git.text(['rev-parse', '--path-format=absolute', '--git-dir']);
        main = realPath(own) === realPath(common);
      } catch (error) {
        if (error instanceof ApplyRefusal) continue;
        throw error;
      }
      if (top !== realPath(space)) found.set(top, main);
    }
    const mains = [...found].filter(([, main]) => main);
    const [target, ...others] = mains.length ? mains : [...found];
    if (target && !others.length) return target[0];
    throw new ApplyRefusal([
      target
        ? `${space} could go into several repos of the workspace: ${[...found.keys()].join(', ')}`
        : `${space} is a worktree of no repo of this workspace`,
    ]);
  }

  async function targets(carnet: Carnet, agent: Agent): Promise<Map<string, Space>> {
    const found = new Map<string, Space>();
    for (const space of spacesOf(agent)) {
      const target = await targetOf(carnet, space.path);
      if (found.has(target)) {
        throw new ApplyRefusal([`${agent.name} has two worktrees of ${target}`]);
      }
      found.set(target, space);
    }
    return found;
  }

  async function keep(git: Git, data: Data): Promise<void> {
    for (const name of REF_NAMES) {
      const commit = data[name];
      if (commit) await git.run(['update-ref', `${data.refs}/${name}`, commit]);
    }
  }

  async function changesOf(git: Git, data: Data): Promise<Change[]> {
    const changes = await git.changes(data.before, data.after);
    const nested = changes.filter((c) => c.from?.mode === GITLINK || c.to?.mode === GITLINK);
    if (nested.length) {
      const files = nested.map((c) => c.path);
      throw new ApplyRefusal(
        [`A submodule or nested repo changes, which cannot be applied`, ...files],
        files,
      );
    }
    return changes;
  }

  // The repo now, with these changes' files even when ignored.
  const current = (git: Git, changes: readonly Change[]) =>
    git.snapshot(changes.map((change) => change.path));

  async function prepared(git: Git, data: Data, conflict?: PreparedRepo['conflict']) {
    const changes = await changesOf(git, data);
    await keep(git, data);
    return {
      data: { ...data, ...(conflict ? { conflict: true } : {}) },
      files: changes.map((change) => change.path),
      conflict,
      empty: changes.length === 0,
    };
  }

  // A file the write would create, which something is already at, ignored ones included.
  const occupied = (git: Git, changes: readonly Change[]) =>
    changes.filter((c) => !c.from && git.isFile(c.path)).map((c) => c.path);

  async function differing(repo: string, raw: ProviderData): Promise<string[]> {
    const git = open(repo);
    const data = dataSchema.parse(raw);
    const changes = await git.changes(data.before, data.after);
    const now = await git.entries(
      await current(git, changes),
      changes.map((c) => c.path),
    );
    return changes.filter((c) => !same(now.get(c.path), c.to)).map((c) => c.path);
  }

  return {
    async repos(carnet, agent) {
      return [...(await targets(carnet, agent)).keys()].sort();
    },

    async prepare(carnet, agent, repo, tag) {
      const git = open(repo);
      await git.requireVersion();
      const space = (await targets(carnet, agent)).get(repo);
      if (!space) throw new ApplyRefusal([`${agent.name} no longer has a worktree of ${repo}`]);
      if (
        (await git.text(['config', '--bool', 'core.sparseCheckout'], { accept: [1] })) === 'true'
      ) {
        throw new ApplyRefusal([`${repo} is a sparse checkout, which cannot be applied to`]);
      }
      // Unmerged files are named first: they are what there is to do.
      await git.unmerged();
      await git.unfinished();
      const base = space.baseCommit;
      if (!base) {
        throw new ApplyRefusal([`The commit ${agent.name}'s worktree starts from is not known`]);
      }
      await git.run(['cat-file', '-e', `${base}^{commit}`]);
      const before = await git.snapshot();
      const worktree = open(space.path);
      const work = await worktree.snapshot();
      const merged = await git.merge(base, before, work);
      const branch =
        space.branch ?? ((await worktree.text(['branch', '--show-current'])) || undefined);
      const data: Data = {
        before,
        after: await git.commit(merged.tree, before),
        work,
        base,
        space: space.path,
        refs: `refs/rucher/apply/${tag}`,
        ...(branch ? { branch } : {}),
      };
      const conflict = merged.conflict;
      if (!conflict) {
        const taken = occupied(git, await changesOf(git, data));
        if (taken.length) {
          throw new ApplyRefusal(
            [`Ignored or unreadable files are in the way of new ones`, ...taken],
            taken,
          );
        }
      }
      return prepared(git, data, conflict);
    },

    async prepareRevert(repo, raw, tag) {
      const git = open(repo);
      const data = dataSchema.parse(raw);
      await git.unmerged();
      await git.unfinished();
      const now = await current(git, await git.changes(data.before, data.after));
      // Three ways, so that what changed since the write stays.
      const merged = await git.merge(data.after, now, data.before);
      const reverted: Data = {
        before: now,
        after: await git.commit(merged.tree, now),
        refs: `refs/rucher/apply/${tag}`,
      };
      return prepared(git, reverted, merged.conflict);
    },

    async moved(repo, raw) {
      const git = open(repo);
      const data = dataSchema.parse(raw);
      const changes = await git.changes(data.before, data.after);
      if (occupied(git, changes).length) return true;
      const now = await git.snapshot(changes.filter((c) => c.from).map((c) => c.path));
      const tree = (commit: string) => git.text(['rev-parse', `${commit}^{tree}`]);
      return (await tree(now)) !== (await tree(data.before));
    },

    async write(repo, raw) {
      const data = dataSchema.parse(raw);
      await open(repo).write(data.before, data.after);
    },

    differing,

    async restore(repo, raw) {
      const git = open(repo);
      const data = dataSchema.parse(raw);
      const changes = await git.changes(data.before, data.after);
      const paths = changes.map((c) => c.path);
      const now = await current(git, changes);
      const found = await git.entries(now, paths);
      const back: Change[] = [];
      const left: string[] = [];
      const rebuilt: string[] = [];
      for (const change of changes) {
        const there = found.get(change.path);
        if (same(there, change.from)) continue;
        if (same(there, change.to)) {
          back.push(change);
          continue;
        }
        // Gone or cut short by a write or a restore: the two commits hold all of it.
        const ours =
          !there ||
          (await git.isPartial(change.path, data.after)) ||
          (await git.isPartial(change.path, data.before));
        if (ours) {
          back.push(change);
          rebuilt.push(change.path);
        } else left.push(change.path);
      }
      if (back.length) {
        const tree = await git.treeWith(
          now,
          back.map((c) => ({ path: c.path, entry: c.from })),
        );
        await git.write(now, await git.commit(tree, now));
        const unfinished = await differing(repo, {
          ...data,
          after: data.before,
          before: data.after,
        });
        left.push(...unfinished.filter((path) => !left.includes(path)));
      }
      return { left, rebuilt, reverted: back.length };
    },

    async handBack(agent, repo, raw) {
      const data = dataSchema.parse(raw);
      const space = spacesOf(agent).find((s) => s.path === data.space);
      if (!space || !data.work)
        throw new ApplyRefusal([`${agent.name} has no worktree of ${repo}`]);
      const git = open(space.path);
      const tree = (commit: string) => git.text(['rev-parse', `${commit}^{tree}`]);
      if ((await tree(await git.snapshot())) !== (await tree(data.work))) {
        throw new ApplyRefusal([`${space.path} changed since the apply was tried`]);
      }
      await git.run(['add', '-A', '.']);
      await git.run(['read-tree', '--reset', '-u', data.after]);
      await git.run(['update-ref', 'HEAD', data.before]);
      await git.run(['read-tree', 'HEAD']);
      const kept = agentSchema.parse(agent.providerData ?? {});
      return space.path === agent.isolatedSpace
        ? { ...kept, baseCommit: data.before }
        : {
            ...kept,
            spaces: kept.spaces!.map((s) =>
              s.path === space.path ? { ...s, baseCommit: data.before } : s,
            ),
          };
    },

    async discard(repo, raw) {
      const git = open(repo);
      const { refs } = dataSchema.parse(raw);
      // A ref that stays only keeps objects alive.
      for (const name of REF_NAMES) {
        await git.run(['update-ref', '-d', `${refs}/${name}`]).catch(() => undefined);
      }
    },
  };
}
