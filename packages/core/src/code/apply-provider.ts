import type { Agent, ProviderData } from '@rucher/carnet';
import type { ApplyEntry } from '@rucher/protocol';
import { exists, processStart, realPath } from '@rucher/system';
import * as z from 'zod/v4';
import {
  type ApplyProvider,
  ApplyRefusal,
  type CommitStep,
  type PreparedRepo,
} from '../apply-provider.ts';
import type { Carnet } from '../carnet.ts';
import { extractSection, readReport } from '../report.ts';
import { type Change, type Entry, fields, Git, linesOf } from './apply-git.ts';
import { followed, pushCommit } from './git-push.ts';

const spaceSchema = z.object({
  path: z.string(),
  baseCommit: z.string().optional(),
  branch: z.string().optional(),
  // The labels of the conflict markers last handed to it, which its work must no longer add.
  markers: z.array(z.string()).optional(),
  // Conflicted files handed back with no marker, as they were then.
  unmarked: z.record(z.string(), z.string()).optional(),
  // Refs keeping the work whose versions a hand back replaced.
  kept: z.array(z.string()).optional(),
  // Of those files, the ref holding the agent's version.
  versions: z.record(z.string(), z.string()).optional(),
  // Handed back files another agent's report says to leave as they are.
  asIs: z.array(z.string()).optional(),
  // Applies whose work the base of a hand back already holds.
  holds: z.array(z.number()).optional(),
});
type Space = z.infer<typeof spaceSchema>;

// What the agent's data holds about its worktree, and about worktrees of other repos.
const agentSchema = z.looseObject({
  baseCommit: z.string().optional(),
  branch: z.string().optional(),
  markers: z.array(z.string()).optional(),
  unmarked: z.record(z.string(), z.string()).optional(),
  kept: z.array(z.string()).optional(),
  versions: z.record(z.string(), z.string()).optional(),
  asIs: z.array(z.string()).optional(),
  holds: z.array(z.number()).optional(),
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
  // The tree of the agent's work, which outlives its commit.
  workTree: z.string().optional(),
  // The folder of refs that keeps those commits.
  refs: z.string(),
  // Conflicted files that carry no marker, and those of them without the agent's version.
  unmarked: z.array(z.string()).optional(),
  unwritten: z.array(z.string()).optional(),
  // The agent's applies this one was made on top of, and those on the stack then.
  rests: z.array(z.number()).optional(),
  stack: z.array(z.number()).optional(),
  // The agent's applies taken back whose changes this one brings again.
  brought: z.array(z.number()).optional(),
  // Files that came back as handed, with the ref of the earlier work holding the agent's version.
  untouched: z.record(z.string(), z.string()).optional(),
});
type Data = z.infer<typeof dataSchema>;

// `ref` is the branch the commits are made on, `head` where it stood, `stashes` those there were.
const planSchema = z.looseObject({
  head: z.string(),
  ref: z.string(),
  tag: z.string(),
  stashes: z.array(z.string()),
});
type Plan = z.infer<typeof planSchema>;

// How the reflog names the commits of one plan.
const actionOf = (tag: string) => `rucher-commit ${tag}`;

const REF_NAMES = ['before', 'after', 'work'] as const;
const GITLINK = '160000';

const same = (a: Entry | undefined, b: Entry | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.mode === b.mode && a.oid === b.oid);
const stamp = (entry: Entry | undefined) => (entry ? `${entry.mode} ${entry.oid}` : '');
// Where an agent says which files it leaves as they were handed to it.
const KEPT_SECTION = 'kept as is';

// One whole path per line, bare or listed.
function keptAsIs(report: string | null): Set<string> {
  const section = extractSection(readReport(report) ?? '', [KEPT_SECTION]) ?? '';
  return new Set(
    section.split('\n').map((line) =>
      line
        .trim()
        .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
        .replaceAll('`', '')
        .replace(/^\.\//, ''),
    ),
  );
}

export function gitApplyProvider(env: NodeJS.ProcessEnv): ApplyProvider {
  const open = (path: string) => new Git(path, env);

  function spacesOf(agent: Agent): Space[] {
    if (!agent.isolatedSpace) throw new ApplyRefusal([`${agent.name} has no worktree`]);
    const data = agentSchema.parse(agent.providerData ?? {});
    const { spaces = [], ...first } = data;
    const own = { ...first, path: agent.isolatedSpace };
    return [own, ...spaces];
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

  // The files of `commit` holding a conflict marker labelled with one of these ids.
  async function marked(git: Git, commit: string, paths: string[], markers: readonly string[]) {
    if (!markers.length || !paths.length) return [];
    const patterns = markers.flatMap((id) => ['-e', `<<<<<<< ${id}`, '-e', `>>>>>>> ${id}`]);
    const found = await git.run(['grep', '-l', '-z', '-F', ...patterns, commit, '--', ...paths], {
      accept: [1],
    });
    return fields(found.stdout).map((name) => name.slice(commit.length + 1));
  }

  // Conflict markers handed back to the agent, which its work still adds.
  async function leftMarkers(git: Git, data: Data, markers: readonly string[] = []) {
    const paths = (await changesOf(git, data)).filter((c) => c.to).map((c) => c.path);
    const files = await marked(git, data.after, paths, markers);
    return files.length
      ? { files, lines: ['These files still hold the conflict markers', ...files] }
      : undefined;
  }

  // What was handed back with no marker and came back as it was, unsaid.
  async function untouched(git: Git, work: string, agent: Agent, space: Space) {
    const handed = space.unmarked ?? {};
    const paths = Object.keys(handed);
    if (!paths.length) return [];
    const now = await git.entries(work, paths);
    const said = keptAsIs(agent.reportPath);
    for (const path of space.asIs ?? []) said.add(path);
    return paths.filter((path) => stamp(now.get(path)) === handed[path] && !said.has(path));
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

  // Each apply's own change, put on top of `onto`.
  async function onTop(git: Git, onto: string, step: CommitStep) {
    let commit = onto;
    for (const raw of step) {
      const data = dataSchema.parse(raw);
      const merged = await git.merge(data.before, commit, data.after);
      if (merged.conflict) return { commit, conflict: merged.conflict };
      commit = await git.commit(merged.tree, commit);
    }
    return { commit, conflict: undefined };
  }

  const exist = async (git: Git, ref: string) => {
    const found = await git.run(['rev-parse', '--verify', '-q', `${ref}^{commit}`], {
      accept: [1],
    });
    return found.status === 0;
  };

  // Newest first. Hooks inherit the reflog action, so their own moves of the branch bear it too:
  // only what was built on the plan's commit counts.
  async function madeBy(git: Git, { head, ref, tag }: Plan): Promise<string[]> {
    const prefix = `${actionOf(tag)}:`;
    const found = new Set<string>();
    // A branch renamed or deleted since: HEAD's reflog named its commits too.
    for (const { commit, subject } of await git.reflog((await exist(git, ref)) ? ref : 'HEAD')) {
      if (subject.startsWith(prefix) && commit !== head) found.add(commit);
    }
    const made: string[] = [];
    for (const commit of found) if (await git.isAncestor(head, commit)) made.push(commit);
    return made;
  }

  const notAlone = (repo: string, files: string[], what: string) => ({
    files,
    lines: [
      `Cannot commit in ${repo} without taking other changes: these files of the stack overlap ${what}`,
      ...files,
    ],
  });

  interface Start {
    from: string;
    rests: number[];
    stack: number[];
    brought: number[];
    // Files of an apply taken back that could not be brought again.
    missed: string[];
  }

  // Where the merge starts: once applied, what that apply took, so only what changed since comes.
  async function mergeBase(
    git: Git,
    carnet: Carnet,
    agent: Agent,
    repo: string,
    space: Space,
    base: string,
  ): Promise<Start> {
    const applies = carnet.applies.ofAgent(agent.id);
    let last: Data | undefined;
    let lastId: number | undefined;
    const stack: number[] = [];
    for (const { id, state } of applies) {
      if (state !== 'applied' && state !== 'committed') continue;
      stack.push(id);
      const data = dataSchema.safeParse(carnet.applies.providerData(id, repo)).data;
      // Another base: its space was handed the repo's state since.
      if (data?.work && data.base === base && data.space === space.path) {
        last = data;
        lastId = id;
      }
    }
    const usable = last && (await exist(git, last.work!)) ? last : undefined;
    const rests = usable ? [...(usable.rests ?? []), lastId!] : (space.holds ?? []);
    let from = usable?.work ?? base;
    if (usable?.unwritten?.length) {
      // What it left out is still to be applied.
      const before = await git.entries(base, usable.unwritten);
      const tree = await git.treeWith(
        from,
        usable.unwritten.map((path) => ({ path, entry: before.get(path) })),
      );
      from = await git.commit(tree, base);
    }
    const taken = applies.filter(({ id, state }) => state === 'unapplied' && rests.includes(id));
    return { stack, ...(await withoutTaken(git, carnet, repo, from, rests, taken)) };
  }

  // Leaves out of `from` what was taken back since, which the merge then brings again.
  async function withoutTaken(
    git: Git,
    carnet: Carnet,
    repo: string,
    start: string,
    rests: readonly number[],
    taken: readonly ApplyEntry[],
  ): Promise<Omit<Start, 'stack'>> {
    let from = start;
    const missed = new Set<string>();
    const kept = new Set(rests);
    const brought = new Set<number>();
    for (const { id, repos } of taken.toReversed()) {
      const raw = carnet.applies.providerData(id, repo);
      if (!raw) {
        kept.delete(id);
        continue;
      }
      const data = dataSchema.parse(raw);
      if (!(await exist(git, data.before)) || !(await exist(git, data.after))) {
        for (const path of repos.find((one) => one.repo === repo)!.files) missed.add(path);
        continue;
      }
      const changes = await git.changes(data.before, data.after);
      const paths = changes.map((change) => change.path);
      const merged = await git.merge(data.after, from, data.before);
      const there = await git.entries(from, paths);
      const left = await git.entries(merged.tree, paths);
      const failed = new Set(merged.conflict?.files);
      const stuck = changes.filter(
        ({ path, from: old }) =>
          failed.has(path) ||
          (same(there.get(path), left.get(path)) && !same(there.get(path), old)),
      );
      const tree = await git.treeWith(
        from,
        paths
          .filter((path) => !stuck.some((change) => change.path === path))
          .map((path) => ({ path, entry: left.get(path) })),
      );
      from = await git.commit(tree, start);
      if (stuck.length) for (const { path } of stuck) missed.add(path);
      else {
        kept.delete(id);
        for (const each of [id, ...(data.brought ?? [])]) brought.add(each);
      }
    }
    return { from, rests: [...kept], brought: [...brought], missed: [...missed] };
  }

  return {
    async planCommit(repo, steps) {
      const git = open(repo);
      await git.requireVersion();
      await git.unmerged();
      await git.unfinished();
      await git.indexLocked();
      const head = await git.text(['rev-parse', '--verify', 'HEAD^{commit}']);
      const tag = Math.random().toString(36).slice(2, 10);
      const data: Plan = { head, ref: await git.headRef(), tag, stashes: await git.stashes() };
      let commit = head;
      let staged = await git.commit(await git.indexTree(), head);
      for (const step of steps) {
        const next = await onTop(git, commit, step);
        if (next.conflict) {
          const what = 'what is not committed, or what was committed since';
          return { data, conflict: notAlone(repo, next.conflict.files, what) };
        }
        const index = await onTop(git, staged, step);
        if (index.conflict) {
          return { data, conflict: notAlone(repo, index.conflict.files, 'what you staged') };
        }
        commit = next.commit;
        staged = index.commit;
      }
      const tree = (of: string) => git.text(['rev-parse', `${of}^{tree}`]);
      return { data, empty: (await tree(commit)) === (await tree(head)) };
    },

    async commit(repo, raw, step, message, started) {
      const git = open(repo);
      const plan = planSchema.parse(raw);
      const tip = () => git.text(['rev-parse', '--verify', `${plan.ref}^{commit}`]);
      const at = await tip();
      if (
        (await git.headRef()) !== plan.ref ||
        at !== ((await madeBy(git, plan))[0] ?? plan.head)
      ) {
        throw new ApplyRefusal([`${repo} moved to another commit or branch meanwhile: try again`]);
      }
      const next = await onTop(git, at, step);
      if (next.conflict) {
        throw new ApplyRefusal(
          notAlone(repo, next.conflict.files, 'what a hook committed').lines,
          next.conflict.files,
        );
      }
      const tree = (commit: string) => git.text(['rev-parse', `${commit}^{tree}`]);
      // Already there, committed by hand.
      if ((await tree(next.commit)) === (await tree(at))) return at;
      const before = await git.snapshot();
      const paths = async (from: string, to: string) =>
        (await git.changes(from, to)).map((c) => c.path);
      try {
        await git.commitAsUser(next.commit, message, actionOf(plan.tag), (processId) => {
          const start = processStart(processId);
          if (start) started({ processId, start });
        });
      } catch (error) {
        const changed = await paths(before, await git.snapshot());
        const lines = [...(error as ApplyRefusal).lines];
        if (changed.length) {
          lines.push('A hook changed these files, left as they are now', ...changed);
        }
        throw new ApplyRefusal(lines, changed);
      }
      const made = await tip();
      if ((await git.headRef()) !== plan.ref || made === at || !(await git.isAncestor(at, made))) {
        throw new ApplyRefusal([`A hook of ${repo} switched branches or moved ${plan.ref}`]);
      }
      // What a hook added on top of the plan, where the checkout held more than the plan.
      const users = new Set(await paths(next.commit, before));
      const taken = (await paths(next.commit, made)).filter((path) => users.has(path));
      if (taken.length) {
        throw new ApplyRefusal(
          [
            `A commit hook of ${repo} added changes that are not of this commit, from these files`,
            ...taken,
          ],
          taken,
        );
      }
      return made;
    },

    async between(repo, from, to) {
      return linesOf(await open(repo).text(['rev-list', `${from}..${to}`]));
    },

    made: (repo, plan) => madeBy(open(repo), planSchema.parse(plan)),

    followed: (repo, ref) => followed(repo, env, ref),

    push: (repo, ask, signal) => pushCommit(repo, env, ask, signal),

    async uncommit(repo, raw) {
      const git = open(repo);
      const plan = planSchema.parse(raw);
      const stashed = (await git.stashes()).filter((line) => !plan.stashes.includes(line));
      const left = stashed.length
        ? [`New stashes in ${repo}, which may hold edits a hook set aside`, ...stashed]
        : [];
      if (!(await exist(git, plan.ref))) {
        const branch = plan.ref.replace('refs/heads/', '');
        return [
          ...left,
          `Branch ${branch} of ${repo} is gone: the commits made on it stay where they are, and the next commit finds them done`,
        ];
      }
      const made = new Set(await madeBy(git, plan));
      if (!made.size) return left;
      const at = await git.text(['rev-parse', '--verify', `${plan.ref}^{commit}`]);
      let back = at;
      while (made.has(back)) {
        if (await git.onRemote(back)) {
          const named = await git.text(['log', '-1', '--format=%h %s', back]);
          left.push(
            `${named} is already on a remote of ${repo}, so it stays, with what is under it. Its entry stays in the stack: commit again to take it off`,
          );
          break;
        }
        back = await git.text(['rev-parse', `${back}^`]);
      }
      if (back !== at) {
        await git.run(['update-ref', '-m', 'rucher: commit undone', plan.ref, back, at]);
      }
      return left;
    },

    async syncIndex(repo, raw) {
      const git = open(repo);
      const plan = planSchema.parse(raw);
      let last: string | undefined;
      // The reflog also names commits that were undone.
      for (const commit of await madeBy(git, plan)) {
        if (!(await git.isAncestor(commit, 'HEAD'))) continue;
        last = commit;
        break;
      }
      if (!last) return;
      const staged = await git.commit(await git.indexTree(), plan.head);
      const merged = await git.merge(plan.head, staged, last);
      // What is staged wins where the two do not combine.
      const kept = new Set(merged.conflict?.files);
      const changes = await git.changes(staged, await git.commit(merged.tree, staged));
      await git.stage(
        changes.filter((c) => !kept.has(c.path)).map((c) => ({ path: c.path, entry: c.to })),
      );
    },

    head(repo) {
      return open(repo).text(['rev-parse', '--verify', 'HEAD^{commit}']);
    },

    async state(repo) {
      const git = open(repo);
      return git.text(['rev-parse', `${await git.snapshot()}^{tree}`]);
    },

    async holdsOnly(raw) {
      const { space, work, unwritten } = dataSchema.parse(raw);
      if (unwritten?.length) return false;
      if (!space || !work || !exists(space)) return true;
      const git = open(space);
      const tree = (commit: string) => git.text(['rev-parse', `${commit}^{tree}`]);
      return (await tree(await git.snapshot())) === (await tree(work));
    },

    async repos(carnet, agent) {
      return [...(await targets(carnet, agent)).keys()].sort();
    },

    async prepare(carnet, agent, repo, tag, anyway) {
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
      const start = await mergeBase(git, carnet, agent, repo, space, base);
      const { from, rests, stack, brought, missed } = start;
      const merged = await git.merge(from, before, work);
      const branch =
        space.branch ?? ((await worktree.text(['branch', '--show-current'])) || undefined);
      const data: Data = {
        before,
        after: await git.commit(merged.tree, before),
        work,
        rests,
        stack,
        brought,
        workTree: await worktree.text(['rev-parse', `${work}^{tree}`]),
        base,
        space: space.path,
        refs: `refs/rucher/apply/${tag}`,
        ...(branch ? { branch } : {}),
      };
      let conflict = merged.conflict ?? (await leftMarkers(git, data, space.markers));
      let unmarked: string[] = [];
      let unwritten: string[] = [];
      if (merged.conflict) {
        const { files } = merged.conflict;
        const ids = [...(space.markers ?? []), before, work];
        const shown = new Set(await marked(git, data.after, files, ids));
        unmarked = files.filter((path) => !shown.has(path));
        const mine = await git.entries(work, unmarked);
        const written = await git.entries(data.after, unmarked);
        unwritten = unmarked.filter((path) => !same(mine.get(path), written.get(path)));
      }
      const back = await untouched(git, work, agent, space);
      if (back.length) {
        data.untouched = Object.fromEntries(
          back.map((path) => [path, space.versions?.[path] ?? work]),
        );
        unwritten = [...new Set([...unwritten, ...back])];
        conflict = {
          files: [...new Set([...(conflict?.files ?? []), ...back])],
          lines: [
            ...(conflict?.lines ?? []),
            'These files came back as they were handed to you, without your version',
            ...back,
          ],
        };
      }
      if (unmarked.length) data.unmarked = unmarked;
      if (unwritten.length) {
        data.unwritten = unwritten;
        // Its worktree, or the refs of its hand backs, hold the only copy.
        delete data.workTree;
      }
      if (!conflict || anyway) {
        const taken = occupied(git, await changesOf(git, data));
        if (taken.length) {
          throw new ApplyRefusal(
            [`Ignored or unreadable files are in the way of new ones`, ...taken],
            taken,
          );
        }
      }
      return {
        ...(await prepared(git, data, conflict)),
        unwritten: [...new Set([...unwritten, ...missed])],
      };
    },

    async prepareRevert(repo, steps, tag) {
      const git = open(repo);
      const applied = steps.map((raw) => dataSchema.parse(raw));
      await git.unmerged();
      await git.unfinished();
      const changes = [];
      for (const data of applied) changes.push(...(await git.changes(data.before, data.after)));
      const now = await current(git, changes);
      let after = now;
      for (const data of applied) {
        // Three ways, so that what changed since the write stays.
        const merged = await git.merge(data.after, after, data.before);
        after = await git.commit(merged.tree, after);
        if (merged.conflict) {
          const reverted: Data = { before: now, after, refs: `refs/rucher/apply/${tag}` };
          return prepared(git, reverted, merged.conflict);
        }
      }
      const reverted: Data = { before: now, after, refs: `refs/rucher/apply/${tag}` };
      return prepared(git, reverted, undefined);
    },

    async committed(repo, raw) {
      const git = open(repo);
      const data = dataSchema.parse(raw);
      const changes = await git.changes(data.before, data.after);
      const paths = changes.map((change) => change.path);
      const head = await git.text(['rev-parse', '--verify', 'HEAD^{commit}']);
      // HEAD without the change: it differs from HEAD only where HEAD holds some of it.
      const without = await git.merge(data.after, head, data.before);
      const there = await git.entries(head, paths);
      const left = await git.entries(without.tree, paths);
      const failed = new Set(without.conflict?.files);
      return changes
        .filter(({ path, from, to }) => {
          const now = there.get(path);
          if (same(now, from)) return false;
          if (same(now, to)) return true;
          // An untracked file of the user's that the change edits.
          if (!now && from && to) return false;
          return failed.has(path) || !same(left.get(path), now);
        })
        .map((change) => change.path);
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

    async missing(repo, raw) {
      const git = open(repo);
      const data = dataSchema.parse(raw);
      const changes = await git.changes(data.before, data.after);
      const paths = changes.map((c) => c.path);
      const now = await current(git, changes);
      // What applying it again would add to the repo is not there.
      const merged = await git.merge(data.before, now, data.after);
      const reworked = new Set(merged.conflict?.files);
      const there = await git.entries(now, paths);
      const again = await git.entries(merged.tree, paths);
      return changes
        .filter(
          (c) =>
            same(there.get(c.path), c.from) ||
            (!reworked.has(c.path) && !same(there.get(c.path), again.get(c.path))),
        )
        .map((c) => c.path);
    },

    sides(raw) {
      const { space, base, before, work, unmarked = [], untouched = {} } = dataSchema.parse(raw);
      if (!space || !base || !work) return [];
      const lines = [
        `In ${space}, \`git diff ${base} ${work}\` is what the agent changed and \`git diff ${base} ${before}\` what the repo did meanwhile.`,
      ];
      const versions = {
        ...Object.fromEntries(unmarked.map((path) => [path, work])),
        ...untouched,
      };
      const shown = Object.entries(versions).map(([path, at]) => `\`git show ${at}:${path}\``);
      if (shown.length) {
        lines.push(
          `In ${space}, these conflicted files carry no marker and may hold the repo's version only: ${Object.keys(versions).join(', ')}. The agent's versions: ${shown.join(', ')}. Change them, or list those to leave as they are, one path per line, under a \`## Kept as is\` heading of your report.`,
        );
      }
      return lines;
    },

    async handable(agent, repo, raw) {
      const data = dataSchema.parse(raw);
      const space = spacesOf(agent).find((s) => s.path === data.space);
      if (!space || !data.work || !exists(space.path)) {
        throw new ApplyRefusal([`${agent.name} has no worktree of ${repo}`]);
      }
      const git = open(space.path);
      await git.unmerged();
      await git.indexLocked();
      const tree = (commit: string) => git.text(['rev-parse', `${commit}^{tree}`]);
      const now = await tree(await git.snapshot());
      if (now === (await tree(data.after))) return 'handed';
      return now === (await tree(data.work)) ? 'ready' : 'stale';
    },

    async handBack(agent, repo, raw) {
      const data = dataSchema.parse(raw);
      const space = spacesOf(agent).find((s) => s.path === data.space);
      if (!space || !data.work)
        throw new ApplyRefusal([`${agent.name} has no worktree of ${repo}`]);
      const git = open(space.path);
      const kept = [...(space.kept ?? [])];
      const ref = `refs/rucher/handed/${data.work}`;
      if (data.unmarked?.length) {
        await git.run(['update-ref', ref, data.work]);
        if (!kept.includes(ref)) kept.push(ref);
      }
      const tree = (commit: string) => git.text(['rev-parse', `${commit}^{tree}`]);
      // Else it is there already, handed back before a crash.
      if ((await tree(await git.snapshot())) !== (await tree(data.after))) {
        await git.run(['add', '-A', '.']);
        await git.run(['read-tree', '--reset', '-u', data.after]);
      }
      await git.run(['update-ref', 'HEAD', data.before]);
      await git.run(['read-tree', 'HEAD']);
      const unmarked = await git.entries(data.after, data.unmarked ?? []);
      const handed = {
        baseCommit: data.before,
        holds: [...new Set([...(data.rests ?? []), ...(data.stack ?? [])])],
        markers: [...new Set([...(space.markers ?? []), data.before, data.work])],
        unmarked: {
          ...space.unmarked,
          ...Object.fromEntries(
            (data.unmarked ?? []).map((path) => [path, stamp(unmarked.get(path))]),
          ),
        },
        kept,
        versions: {
          ...space.versions,
          ...Object.fromEntries((data.unmarked ?? []).map((path) => [path, ref])),
          ...data.untouched,
        },
        // Handed back anew, what was said of them no longer holds.
        asIs: space.asIs?.filter((path) => !data.unmarked?.includes(path)),
      };
      const own = agentSchema.parse(agent.providerData ?? {});
      return space.path === agent.isolatedSpace
        ? { ...own, ...handed }
        : {
            ...own,
            spaces: own.spaces!.map((s) => (s.path === space.path ? { ...s, ...handed } : s)),
          };
    },

    keepSaid(agent, report) {
      const data = agentSchema.parse(agent.providerData ?? {});
      const said = keptAsIs(report);
      const add = <T extends { unmarked?: Space['unmarked']; asIs?: Space['asIs'] }>(of: T) => {
        const listed = Object.keys(of.unmarked ?? {}).filter((path) => said.has(path));
        return listed.length ? { ...of, asIs: [...new Set([...(of.asIs ?? []), ...listed])] } : of;
      };
      return { ...add(data), ...(data.spaces ? { spaces: data.spaces.map(add) } : {}) };
    },

    async settled(agent) {
      const data = agentSchema.parse(agent.providerData ?? {});
      for (const space of agent.isolatedSpace ? spacesOf(agent) : []) {
        for (const ref of space.kept ?? []) {
          // A ref that stays only keeps objects alive.
          await open(space.path)
            .run(['update-ref', '-d', ref])
            .catch(() => undefined);
        }
      }
      const clear = <T extends object>(of: T) => ({
        ...of,
        markers: undefined,
        unmarked: undefined,
        kept: undefined,
        versions: undefined,
        asIs: undefined,
      });
      return { ...clear(data), ...(data.spaces ? { spaces: data.spaces.map(clear) } : {}) };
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
