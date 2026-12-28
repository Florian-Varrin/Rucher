import { runAsync } from '@rucher/system';
import type { Followed, PushAsk, PushOutcome } from '../apply-provider.ts';
import { linesOf, withoutRedirects } from './apply-git.ts';

// A pre-push hook may run tests; a remote that never answers must still end.
const TIMEOUT_MS = 10 * 60_000;
const SAID_LINES = 20;

type Run = (args: string[], accept?: number[]) => Promise<{ ok: boolean; said: string }>;

function runner(repo: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Run {
  return async (args, accept = []) => {
    const result = await runAsync('git', args, {
      cwd: repo,
      env: { ...withoutRedirects(env), LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
      signal,
    });
    if (result.status === 0 || accept.includes(result.status!)) {
      return { ok: result.status === 0, said: result.stdout.toString('utf8').trim() };
    }
    const said = linesOf(`${result.stdout.toString('utf8')}\n${result.stderr.toString('utf8')}`);
    const why = result.aborted ? 'it was stopped before it ended' : `git ${args[0]} failed`;
    throw new Error([why, ...said.slice(-SAID_LINES)].join('\n'));
  };
}

const branchOf = (ref: string) =>
  ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;

async function destination(git: Run, branch: string) {
  const config = async (key: string) => (await git(['config', '--get', key], [1])).said;
  const remote = await config(`branch.${branch}.remote`);
  const merge = await config(`branch.${branch}.merge`);
  if (!remote || remote === '.' || !merge.startsWith('refs/heads/')) return undefined;
  const name = merge.slice('refs/heads/'.length);
  const pushed =
    (await config(`branch.${branch}.pushRemote`)) || (await config('remote.pushDefault'));
  let unusual: string | undefined;
  if (pushed && pushed !== remote) unusual = `your config has git push go to ${pushed}`;
  else if (name !== branch) unusual = `${branch} follows a branch of another name`;
  else if (
    (await config('push.default')) === 'nothing' ||
    (await config(`remote.${remote}.push`)) ||
    (await config(`remote.${remote}.mirror`)) === 'true'
  ) {
    unusual = 'your config changes what git push sends';
  }
  return { remote, merge, to: `${remote}/${name}`, unusual };
}

export async function followed(
  repo: string,
  env: NodeJS.ProcessEnv,
  ref: string,
): Promise<Followed | undefined> {
  const branch = branchOf(ref);
  if (branch === undefined) return undefined;
  const found = await destination(runner(repo, env, AbortSignal.timeout(TIMEOUT_MS)), branch);
  return found && { to: found.to, unusual: found.unusual };
}

/** Sends `commit` to the branch that `ref` already follows, as the user's own git, never forced. */
export async function pushCommit(
  repo: string,
  env: NodeJS.ProcessEnv,
  { ref, commit, own, to: asked, allowed }: PushAsk,
  stop: AbortSignal,
): Promise<PushOutcome> {
  const git = runner(repo, env, AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]));
  const branch = branchOf(ref);
  if (branch === undefined) return { state: 'unfollowed', why: 'the checkout is on no branch' };
  let to: string | undefined;
  try {
    // Taken off the branch since: not what was committed there any more.
    if (!(await git(['merge-base', '--is-ancestor', commit, ref], [1, 128])).ok) {
      return { state: 'unfollowed', why: `${branch} no longer holds the commit` };
    }
    const found = await destination(git, branch);
    if (!found) return { state: 'unfollowed', why: `${branch} follows no remote branch` };
    const { remote, merge, unusual } = found;
    to = found.to;
    if (asked !== undefined && asked !== to) {
      throw new Error(`${branch} follows ${to} now, not ${asked}`);
    }
    if (unusual && asked === undefined) return { state: 'unusual', to, why: unusual };
    const urls = linesOf((await git(['remote', 'get-url', '--push', '--all', remote])).said);
    const others = new Set<string>();
    let behind = false;
    for (const url of urls) {
      const tip = linesOf((await git(['ls-remote', url, merge])).said)
        .map((line) => line.split('\t'))
        .find(([, name]) => name === merge)?.[0];
      // Pushing would create it.
      if (!tip) return { state: 'unfollowed', why: `${to} does not exist on the remote` };
      const known = (await git(['cat-file', '-e', `${tip}^{commit}`], [1, 128])).ok;
      const ancestor = async (a: string, b: string) =>
        (await git(['merge-base', '--is-ancestor', a, b], [1])).ok;
      if (known && (await ancestor(commit, tip))) continue;
      behind = true;
      if (!own) continue;
      // What would be sent cannot be told from here.
      if (!known || !(await ancestor(tip, commit))) {
        throw new Error(`${to} has commits that ${branch} does not: pull them first`);
      }
      const sent = await git([
        'log',
        '--no-show-signature',
        '--format=%H %h %s',
        `${tip}..${commit}`,
      ]);
      for (const line of linesOf(sent.said)) {
        const [hash, ...named] = line.split(' ');
        if (!own.includes(hash!)) others.add(named.join(' '));
      }
    }
    if (!behind) return { state: 'there', to };
    if (others.size) return { state: 'others', to, commits: [...others] };
    if (allowed && !allowed()) return { state: 'withdrawn' };
    await git([
      'push',
      '--porcelain',
      '--no-force',
      '--no-follow-tags',
      '--recurse-submodules=no',
      remote,
      `${commit}:${merge}`,
    ]);
    return { state: 'pushed', to };
  } catch (error) {
    return { state: 'refused', to, branch, lines: (error as Error).message.split('\n') };
  }
}
