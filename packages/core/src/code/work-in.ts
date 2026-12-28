import type { Agent } from '@rucher/carnet';
import { runsAgents } from '../agent-runtime.ts';
import type { Carnet } from '../carnet.ts';
import { integratedCommit, SNAPSHOT_EMAIL, syncGit } from './apply-git.ts';
import { listWorktrees } from './git-clean.ts';

export interface Space {
  path: string;
  baseCommit?: string | undefined;
  branch?: string | undefined;
}

interface HandedBack {
  holds?: number[];
  unmarked?: object;
}

const SHOWN_FILES = 5;

export function spacesOf(agent: Agent): Space[] {
  if (!agent.isolatedSpace) return [];
  const data = agent.providerData as
    | { baseCommit?: string; branch?: string; spaces?: Space[] }
    | undefined;
  return [
    { path: agent.isolatedSpace, baseCommit: data?.baseCommit, branch: data?.branch },
    ...(data?.spaces ?? []),
  ];
}

// A worktree handed back a merge starts from work of its own agent: its changes no longer show all.
function handedBack(agent: Agent, path: string): boolean {
  const data = (agent.providerData ?? {}) as HandedBack & { spaces?: (HandedBack & Space)[] };
  const held =
    path === agent.isolatedSpace ? data : data.spaces?.find((space) => space.path === path);
  return !!held?.holds?.length || Object.keys(held?.unmarked ?? {}).length > 0;
}

function shown(files: readonly string[]): string {
  const more = files.length - SHOWN_FILES;
  return `${files.slice(0, SHOWN_FILES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/**
 * Why the work of this worktree is not known to be in: undefined when nothing changed in it, or when
 * a commit `said` names holds the same content for every file changed.
 */
export function workNotIn(
  carnet: Carnet,
  agent: Agent,
  space: Space,
  said: string | undefined,
): string | undefined {
  if (handedBack(agent, space.path)) return 'it was handed back a merge that was not applied since';
  try {
    const repo = listWorktrees(space.path)[0]!.path;
    const git = syncGit(repo, carnet.env);
    const commitOf = (name: string) =>
      git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`], {
        accept: [1, 128],
      }).stdout.trim();
    const differing = (from: string, to: string) =>
      git(['diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to])
        .stdout.split('\0')
        .filter(Boolean);
    const work = integratedCommit(space.path, carnet.env);
    // A base named after HEAD moves with the worktree.
    const base =
      space.baseCommit && !/^(HEAD|@)($|[~^@{])/.test(space.baseCommit)
        ? commitOf(space.baseCommit)
        : git(['merge-base', 'HEAD', work]).stdout.trim();
    if (!base) return 'the commit it starts from is not known';
    const changed = differing(base, work);
    if (!changed.length) return undefined;
    if (!said) return `no commit is known to hold ${shown(changed)}`;
    // One commit per repo, or a sentence around it.
    const commits = [...new Set(said.split(/[\s,;:()]+/).filter(Boolean))]
      .map(commitOf)
      .filter((commit) => commit && reachable(git, commit));
    if (!commits.length) return `${said} names no commit of a branch of ${repo}`;
    const missing = commits.map((commit) => {
      const other = new Set(differing(work, commit));
      return changed.filter((path) => other.has(path));
    });
    if (missing.some((files) => !files.length)) return undefined;
    const least = missing.reduce((a, b) => (b.length < a.length ? b : a));
    return `${said} does not hold the same content for ${shown(least)}`;
  } catch (error) {
    return `it could not be compared: ${(error as Error).message}`;
  }
}

function reachable(git: ReturnType<typeof syncGit>, commit: string): boolean {
  const inHead = git(['merge-base', '--is-ancestor', commit, 'HEAD'], { accept: [1] }).status === 0;
  return (
    inHead ||
    git(['for-each-ref', '--count=1', '--contains', commit, 'refs/heads', 'refs/remotes'])
      .stdout !== ''
  );
}

/** Whether deleting the branch would lose a commit that no other branch, tag or remote holds. */
export function holdsOnlyCopy(carnet: Carnet, repo: string, branch: string): boolean {
  const others = ['--not', `--exclude=${branch}`, '--branches', '--remotes', '--tags', 'HEAD'];
  const authors = syncGit(
    repo,
    carnet.env,
  )(['log', '--format=%ae', `refs/heads/${branch}`, ...others]).stdout.split('\n');
  return authors.some((author) => author !== '' && author !== SNAPSHOT_EMAIL);
}

/** Whether the server runs this agent, so that nothing it wrote may go unless it is known to be in. */
export function guarded(carnet: Carnet, agent: { session: string }): boolean {
  return runsAgents(carnet, agent.session);
}
