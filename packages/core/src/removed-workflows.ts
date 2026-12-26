import { join } from 'node:path';
import {
  globalConfigPath,
  type OldWorkflows,
  oldWorkflows,
  oldWorkflowsWarning,
} from '@rucher/config';
import { renderMainContext } from '@rucher/render';
import { exists, mkdir, readFile, rucherPaths, writeFileAtomic } from '@rucher/system';
import { runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import type { Workspace } from '@rucher/carnet';
import { workspaceFilePath } from './workspace/workspace.ts';

const SHOWN_FILE = 'removed-workflows.json';

function readJsonIf(path: string): unknown {
  try {
    return JSON.parse(readFile(path));
  } catch {
    return undefined;
  }
}

/** The workflow files and keys left in the user's folder and these workspaces. */
export function findOldWorkflows(
  env: NodeJS.ProcessEnv,
  workspaces: readonly Workspace[],
): OldWorkflows[] {
  const userFolder = rucherPaths(env).config;
  const configs = [
    globalConfigPath(userFolder),
    ...workspaces.map((workspace) => workspaceFilePath(workspace.name, env)),
  ].map((path) => ({ path, value: readJsonIf(path) }));
  return oldWorkflows(userFolder, workspaces, configs);
}

/**
 * The warning for the places a reader has not been told of, which are then marked as told: a start
 * says each place once.
 */
export function takeOldWorkflowsWarning(
  env: NodeJS.ProcessEnv,
  reader: 'server' | 'session',
  workspaces: readonly Workspace[],
): string | undefined {
  const places = findOldWorkflows(env, workspaces);
  if (!places.length) return undefined;
  const { state } = rucherPaths(env);
  const file = join(state, SHOWN_FILE);
  const kept = exists(file) ? readJsonIf(file) : undefined;
  const shown = new Set(Array.isArray(kept) ? (kept as string[]) : []);
  const unseen = places.filter(({ place }) => !shown.has(`${reader} ${place}`));
  if (!unseen.length) return undefined;
  for (const { place } of unseen) shown.add(`${reader} ${place}`);
  try {
    mkdir(state, { recursive: true });
    writeFileAtomic(file, `${JSON.stringify([...shown])}\n`);
  } catch {
    // Told again next time.
  }
  return oldWorkflowsWarning(unseen);
}

/** The runs that went with workflows, for a main the server does not run: it reads them now. */
export function takeRemovedRunsNotice(carnet: Carnet, session: string): string | undefined {
  if (runsAgents(carnet, session)) return undefined;
  const pending = carnet.mainContext
    .pending(session)
    .filter((item) => item.kind === 'workflows.removed');
  if (!pending.length) return undefined;
  const ids = pending.map((item) => item.id);
  const due = carnet.mainContext.deliver(session, 'message', ids);
  return due.length ? renderMainContext(due).text : undefined;
}

/** All a server's main is told of the removed workflows when its session opens. */
export function queueRemovedWorkflows(carnet: Carnet, session: string): void {
  if (!runsAgents(carnet, session)) return;
  const workspaces = carnet.workspace ? [carnet.workspace] : [];
  queue(carnet, session, takeOldWorkflowsWarning(carnet.env, 'session', workspaces));
}

function queue(carnet: Carnet, session: string, text: string | undefined): void {
  if (text) carnet.mainContext.enqueue(session, { kind: 'workflows.removed', data: { text } });
}
