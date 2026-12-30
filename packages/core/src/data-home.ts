import { type Agent } from '@rucher/carnet';
import { RucherError } from '@rucher/protocol';
import {
  databasePath,
  exists,
  homedir,
  readFile,
  realDatabasePaths,
  realPath,
  rucherPaths,
  strictlyInside,
} from '@rucher/system';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type { Carnet } from './carnet.ts';

// Written at the root of a copy of the real data.
export const COPY_MARKER = 'copy.json';

export interface DataHome {
  folder: string;
  // test: a home of its own that holds nothing of the real data.
  kind: 'real' | 'copy' | 'test';
  copiedAt?: string | undefined;
}

// Links are followed as far as the path exists.
function physical(path: string): string {
  if (exists(path) || dirname(path) === path) return realPath(path);
  return join(physical(dirname(path)), basename(path));
}

const within = (folder: string, path: string): boolean => {
  const [root, target] = [physical(folder), physical(path)];
  return root === target || strictlyInside(target, root);
};

function copiedAt(marker: string): string | undefined {
  try {
    const { copiedAt: at } = JSON.parse(readFile(marker)) as { copiedAt?: unknown };
    return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : undefined;
  } catch {
    return undefined;
  }
}

const isRealData = (env: NodeJS.ProcessEnv): boolean => {
  if (!env.RUCHER_HOME) return true;
  const database = physical(databasePath(env));
  return realDatabasePaths(env).some((real) => physical(real) === database);
};

/**
 * What keeps the names a data folder gives in places shared by all apart from those of the data it
 * may be a copy of; empty for the real one.
 */
export function dataSuffix(env: NodeJS.ProcessEnv): string {
  if (isRealData(env)) return '';
  return `-${createHash('sha256')
    .update(physical(databasePath(env)))
    .digest('hex')
    .slice(0, 8)}`;
}

export function dataHome(carnet: Carnet): DataHome {
  const { env } = carnet;
  const folder = env.RUCHER_HOME || rucherPaths(env).data;
  const reals = realDatabasePaths(env);
  if (isRealData(env)) return { folder, kind: 'real' };
  const marker = join(folder, COPY_MARKER);
  if (exists(marker)) return { folder, kind: 'copy', copiedAt: copiedAt(marker) };
  // A copy made without a marker still records folders of the real data.
  // A path was recorded as it was reached then: through a link, or resolved.
  const folders = reals.flatMap((real) => [dirname(real), physical(dirname(real))]);
  const copied = [...new Set(folders)].some((data) => carnet.agents.recordedUnder(data));
  return { folder, kind: copied ? 'copy' : 'test' };
}

function tilde(carnet: Carnet, path: string): string {
  const home = carnet.env.HOME || homedir();
  return strictlyInside(path, home) ? `~${path.slice(home.length)}` : path;
}

/** What to tell of a data folder that is not the real one. */
export function dataNotice(carnet: Carnet, home: DataHome): string | undefined {
  if (home.kind === 'real') return undefined;
  const parts = ['Test data', tilde(carnet, home.folder)];
  if (home.kind === 'copy') {
    const date = home.copiedAt
      ? new Date(home.copiedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
      : undefined;
    parts.push(date ? `copied on ${date}` : 'copy date unknown');
    const refresh = carnet.env.RUCHER_COPY_REFRESH;
    if (refresh) parts.push(`refresh: ${refresh}`);
  }
  return parts.join(' · ');
}

export function dataStatus(carnet: Carnet) {
  const home = dataHome(carnet);
  const notice = dataNotice(carnet, home);
  return {
    folder: tilde(carnet, home.folder),
    real: home.kind === 'real',
    ...(home.copiedAt ? { copiedAt: home.copiedAt } : {}),
    ...(notice ? { notice } : {}),
  };
}

/** Why a copy must not touch this path; undefined off a copy, or inside it. */
export function outsideCopy(carnet: Carnet, what: string, path: string): string | undefined {
  const home = dataHome(carnet);
  if (home.kind !== 'copy' || within(home.folder, path)) return undefined;
  return `Outside this copy: ${what} is ${tilde(carnet, path)}, not in ${tilde(carnet, home.folder)}`;
}

/** Why a copy must not start, resume, apply or clean this agent. */
export function copyRefusal(carnet: Carnet, agent: Agent): string | undefined {
  const folders: [string, string | null | undefined][] = [
    ['worktree', agent.isolatedSpace],
    ['sandbox', agent.sandbox],
    ['report', agent.reportPath],
    ['run folder', carnet.workspace?.runDirectory],
  ];
  for (const [what, path] of folders) {
    if (!path) continue;
    const refusal = outsideCopy(carnet, `the ${what} of ${agent.name}`, path);
    if (refusal) return refusal;
  }
  return undefined;
}

/** Why resuming everything leaves alone what a copy took from the real data. */
export function beforeCopy(carnet: Carnet, ...created: string[]): string | undefined {
  const home = dataHome(carnet);
  if (home.kind !== 'copy') return undefined;
  const copied = home.copiedAt ? Date.parse(home.copiedAt) : Infinity;
  if (created.every((at) => Date.parse(at) >= copied)) return undefined;
  return 'it was there before this copy of the data';
}

export function refuseOutsideCopy(refusal: string | undefined): void {
  if (refusal) throw new RucherError('OUTSIDE_COPY', refusal);
}
