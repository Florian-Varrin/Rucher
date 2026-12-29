import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type Carnet,
  checkSpecFolder,
  SPEC_INDEX_FILE,
  SPEC_SKILL,
  type SpecCheck,
  type SpecFolderChanges,
  type SpecIndexRequest,
  specIndexRequestText,
} from '@rucher/core';
import { RucherError } from '@rucher/protocol';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { CliError, resolveSession } from '../session.ts';

export interface SpecOptions {
  session?: string | undefined;
  agent?: string | undefined;
  index?: string | undefined;
}

export type WithCarnet = (run: (carnet: Carnet) => void) => void;

const named = (folder: string, indexFile: string) =>
  indexFile === SPEC_INDEX_FILE ? folder : `${folder} (index ${indexFile})`;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function check(io: Io, folder: string, index: string | undefined): SpecCheck {
  return checkSpecFolder({ path: folder, index, cwd: io.cwd }, io.env);
}

function printRequest(
  io: Io,
  { folder, indexFile }: { folder: string; indexFile: string },
  asked: Pick<SpecIndexRequest, 'update' | 'entries' | 'attach'> = {},
): void {
  io.stderr(
    'An agent can do it: paste this into your session, then accept the index it hands in.\n',
  );
  io.stdout(
    specIndexRequestText({ folder, indexFile, defaultIndexFile: SPEC_INDEX_FILE, ...asked }),
  );
}

/** Errors and warnings of a checked folder; false when it has errors. */
function printCheck(io: Io, checked: SpecCheck): boolean {
  const colors = paint(io);
  const { folder, indexFile, index, problems } = checked;
  if (!index) {
    io.stdout(`${named(folder, indexFile)}: ${colors.yellow(`no index ${indexFile}`)}\n`);
    return false;
  }
  const revision = index.revision === undefined ? '' : `, revision ${index.revision}`;
  io.stdout(
    `${named(folder, indexFile)}: ${count(index.entries.length, 'entry', 'entries')}${revision}\n`,
  );
  for (const { severity, message } of problems) {
    const label = severity === 'error' ? 'error' : colors.yellow('warning');
    io.stdout(`  ${label}: ${message}\n`);
  }
  return problems.every((problem) => problem.severity !== 'error');
}

export function specImport(
  io: Io,
  withCarnet: WithCarnet,
  folder: string,
  options: SpecOptions = {},
): number {
  const checked = check(io, folder, options.index);
  if (!checked.index) {
    io.stderr(`${checked.folder} has no index ${checked.indexFile}: nothing is attached.\n`);
    printRequest(io, checked, { attach: options.agent ?? 'session' });
    return 1;
  }
  withCarnet((carnet) => {
    const session = resolveSession(carnet, options.session);
    carnet.specs.add(session.id, {
      path: folder,
      index: options.index,
      agent: options.agent,
      cwd: io.cwd,
    });
    const scope = options.agent ? `agent ${options.agent}` : 'the session';
    io.stdout(`attached to ${scope}: `);
    printCheck(io, checked);
  });
  return 0;
}

export function specRemove(
  carnet: Carnet,
  io: Io,
  folder: string,
  options: SpecOptions = {},
): void {
  const session = resolveSession(carnet, options.session);
  carnet.specs.remove(session.id, {
    path: folder,
    index: options.index,
    agent: options.agent,
    cwd: io.cwd,
  });
  io.stdout(`removed: ${resolve(io.cwd, folder)}\n`);
}

function attached(carnet: Carnet, options: SpecOptions) {
  const session = resolveSession(carnet, options.session);
  return carnet.specs.folders(session.id, { agent: options.agent });
}

export function specIndex(
  io: Io,
  withCarnet: WithCarnet,
  folder: string | undefined,
  options: SpecOptions = {},
): number {
  if (folder !== undefined) return printCheck(io, check(io, folder, options.index)) ? 0 : 1;
  let code = 0;
  withCarnet((carnet) => {
    const folders = attached(carnet, options);
    if (!folders.length) io.stdout(`${paint(io).dim('no spec folder attached')}\n`);
    for (const { path, indexFile } of folders) {
      try {
        if (!printCheck(io, check(io, path, indexFile))) code = 1;
      } catch (error) {
        if (!(error instanceof RucherError)) throw error;
        io.stdout(`${named(path, indexFile)}: error: ${error.message}\n`);
        code = 1;
      }
    }
  });
  return code;
}

function printChanges(io: Io, folder: SpecFolderChanges): void {
  const colors = paint(io);
  const name = `${named(folder.path, folder.indexFile)} ${colors.dim(`(${folder.level})`)}`;
  if (folder.problem !== undefined) {
    io.stdout(`${name}: ${colors.yellow(folder.problem)}\n`);
    return;
  }
  const { since, revision, entries, stale } = folder;
  if (stale) io.stdout(`${name}: ${colors.yellow(stale)}\n`);
  const from = since.revision === null ? since.at : `revision ${since.revision}`;
  const to = revision !== null && revision !== since.revision ? ` → ${revision}` : '';
  if (!entries.length) {
    io.stdout(`${name}: no change since ${from}${to}\n`);
    return;
  }
  io.stdout(`${name}: since ${from}${to}\n`);
  for (const entry of entries) {
    const note = entry.missing
      ? 'file missing'
      : entry.descriptionMayBeStale
        ? 'description may be stale'
        : '';
    const flag = note && colors.yellow(`  ${note}`);
    io.stdout(`  ${entry.change.padEnd(8)}  ${entry.id}  ${colors.dim(entry.path)}${flag}\n`);
    for (const section of entry.missing ? [] : entry.sections) {
      io.stdout(`    ${section.change.padEnd(8)}  ${entry.id}#${section.title}\n`);
    }
  }
}

export function specDiff(
  carnet: Carnet,
  io: Io,
  options: SpecOptions & { since?: string | undefined } = {},
): number {
  const session = resolveSession(carnet, options.session);
  const since = options.since ? { revision: options.since } : ({ previous: true } as const);
  const folders = carnet.specs.changes(session.id, since, { agent: options.agent });
  if (!folders.length) io.stdout(`${paint(io).dim('no spec folder attached')}\n`);
  for (const folder of folders) printChanges(io, folder);
  return folders.some((folder) => folder.problem !== undefined) ? 1 : 0;
}

function onlyFolder(
  withCarnet: WithCarnet,
  options: SpecOptions,
): { path: string; indexFile: string } {
  let found: { path: string; indexFile: string }[] = [];
  withCarnet((carnet) => {
    found = attached(carnet, options).filter(
      (folder) => options.index === undefined || folder.indexFile === options.index,
    );
  });
  if (found.length === 1) return found[0]!;
  const names = found.map((folder) => named(folder.path, folder.indexFile)).join(', ');
  throw new RucherError(
    'SPEC_NOT_FOUND',
    found.length
      ? `Several spec folders are attached, name one with --folder: ${names}`
      : 'No spec folder is attached: name one with --folder',
  );
}

// Known only for an attached folder, whose states Rucher has kept.
function outdatedIds(withCarnet: WithCarnet, checked: SpecCheck, options: SpecOptions): string[] {
  let ids: string[] = [];
  try {
    withCarnet((carnet) => {
      const session = resolveSession(carnet, options.session);
      const folders = carnet.specs.staleDescriptions(session.id, { agent: options.agent });
      const found = folders.find(
        ({ folder, indexFile }) =>
          indexFile === checked.indexFile && realpathSync(folder) === realpathSync(checked.folder),
      );
      ids = found?.ids ?? [];
    });
  } catch (error) {
    // A folder given by path needs neither a workspace nor a session.
    if (!(error instanceof RucherError || error instanceof CliError)) throw error;
  }
  return ids;
}

export function specRegen(
  io: Io,
  withCarnet: WithCarnet,
  ids: readonly string[],
  options: SpecOptions & { folder?: string | undefined } = {},
): number {
  const target =
    options.folder === undefined
      ? onlyFolder(withCarnet, options)
      : { path: options.folder, indexFile: options.index };
  let checked: SpecCheck;
  try {
    checked = check(io, target.path, target.indexFile);
  } catch (error) {
    if (!(error instanceof RucherError) || error.code !== 'CONFIG_INVALID') throw error;
    const folder = resolve(io.cwd, target.path);
    printRequest(io, { folder, indexFile: target.indexFile ?? SPEC_INDEX_FILE }, { update: true });
    return 0;
  }
  if (!checked.index) {
    printRequest(io, checked);
    return 0;
  }
  const known = checked.index.entries.map((entry) => entry.id);
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length) {
    throw new RucherError(
      'SPEC_NOT_FOUND',
      `No spec entry ${unknown.join(', ')}: ${known.join(', ') || 'the index has none'}`,
    );
  }
  const problems = ids.length
    ? []
    : checked.problems.filter((one) => one.severity === 'error' || one.unlisted !== undefined);
  const chosen = ids.length ? ids : outdatedIds(withCarnet, checked, options);
  if (!chosen.length && !problems.length) {
    io.stdout('nothing to redo: name the entries to regenerate them anyway\n');
    return 0;
  }
  // With problems to fix, the launch reads them and the outdated entries from the folder.
  const entries = ids.length || !problems.length ? chosen : undefined;
  printRequest(io, checked, { update: true, entries });
  return 0;
}

export function specSkill(io: Io, folder: string | undefined): void {
  if (folder === undefined) {
    io.stdout(SPEC_SKILL);
    return;
  }
  const directory = join(resolve(io.cwd, folder), 'rucher-spec');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'SKILL.md'), SPEC_SKILL);
  io.stdout(`written: ${join(directory, 'SKILL.md')}\n`);
}
