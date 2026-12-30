import { RucherError } from '@rucher/protocol';
import { processAlive } from '@rucher/system';
import {
  type Carnet,
  formatClock,
  type Workspace,
  workspaceExists,
  workspaceLabel,
  loadWorkspace,
  type MoveOptions,
  repoPathFor,
  type Session,
  archiveSession,
  gitCleanup,
  type SessionState,
  shortId,
} from '@rucher/core';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { CliError, findSession } from '../session.ts';
import { refreshStatusLine } from '../status-line.ts';

export interface SessionsOptions {
  all?: boolean | undefined;
  now?: Date | undefined;
}

function lastActive(at: string, now: Date): string {
  const date = new Date(at);
  return date.toDateString() === now.toDateString()
    ? formatClock(date)
    : date.toISOString().slice(0, 10);
}

function row(carnet: Carnet, session: Session, state: SessionState, now: Date): string[] {
  const open = carnet.agents.list(session.id).length;
  return [
    session.name ?? session.id.slice(0, 8),
    session.pinnedAt === null ? session.kind : `${session.kind}, pinned`,
    state.activity,
    state.age,
    repoPathFor(carnet.workspace, session.cwd) ?? session.repo ?? '',
    lastActive(session.lastActiveAt, now),
    open ? `${open} agent${open > 1 ? 's' : ''}` : '',
    session.purpose ?? '',
  ];
}

export function sessionsOnce(carnet: Carnet, io: Io, options: SessionsOptions = {}): void {
  const colors = paint(io);
  const listed = carnet.sessions.list({ includeTemp: true, includeArchived: options.all });
  const states = carnet.sessions.states(listed);
  const sessions = listed
    .filter((session) => {
      const age = states.get(session.id)?.age;
      return options.all || (age !== 'dormant' && age !== 'archived');
    })
    .toSorted((a, b) => Number(b.pinnedAt !== null) - Number(a.pinnedAt !== null));
  if (sessions.length === 0) {
    const hint = options.all ? '' : ' (dormant and archived ones are hidden, use --all)';
    io.stdout(`${colors.dim(`no active session yet${hint}`)}\n`);
    return;
  }
  const now = options.now ?? new Date();
  const rows = sessions.map((session) => ({
    session,
    cells: row(carnet, session, states.get(session.id)!, now),
  }));
  const widths = rows.reduce<number[]>(
    (current, { cells }) =>
      cells.map((cell, column) => Math.max(current[column] ?? 0, cell.length)),
    [],
  );
  const lines = rows.map(({ session, cells }) => {
    const styled = cells.map((cell, column) => {
      const padded = column < cells.length - 1 ? cell.padEnd(widths[column] ?? 0) : cell;
      if (column === 0) return colors.bold(padded);
      if (column === 1 && session.kind === 'temp') return colors.dim(padded);
      if (column === 3 && session.archivedAt !== null) return colors.dim(padded);
      return padded;
    });
    return styled.join('  ').trimEnd();
  });
  io.stdout(`${lines.join('\n')}\n`);
}

export function sessionsMerge(
  carnet: Carnet,
  fromReference: string,
  intoReference: string,
  io: Io,
): void {
  const from = findSession(carnet, fromReference);
  const into = findSession(carnet, intoReference);
  const result = carnet.sessions.merge(from.id, into.id);
  for (const session of [from, into]) refreshStatusLine(carnet, session.id, io.env);
  const label = (session: Session) => session.name ?? session.id.slice(0, 8);
  const lines = [
    `merged ${label(from)} into ${label(result.session)}`,
    `  agents moved: ${result.movedAgents.join(', ') || 'none'}`,
    ...(result.closedAgents.length
      ? [`  agents closed (name already open): ${result.closedAgents.join(', ')}`]
      : []),
    `  events moved: ${result.movedEvents}`,
    `  Main line moved: ${result.movedTable ? 'yes' : 'no'}`,
  ];
  io.stdout(`${lines.join('\n')}\n`);
}

function label(session: Session): string {
  return session.name ?? shortId(session.id);
}

export function workspaced(name: string, io: Io): Workspace {
  if (!workspaceExists(name, io.env)) {
    throw new CliError(`No workspace named "${name}"`, 'see rucher ws list');
  }
  return loadWorkspace(name, io.env);
}

export function sessionsMove(
  carnet: Carnet,
  reference: string,
  workspaceReference: string,
  io: Io,
  options: MoveOptions = {},
): void {
  const session = findSession(carnet, reference);
  const target = workspaced(workspaceReference, io).name;
  const result = carnet.sessions.move(session.id, target, options);
  const into = result.into ? ` into ${label(result.into)}` : '';
  const lines = [
    `${options.dryRun ? 'would move' : 'moved'} ${label(session)} from ${workspaceLabel(carnet.workspace)} to ${target}${into}`,
    `  agents moved: ${result.movedAgents.join(', ') || 'none'}`,
    ...(result.skippedAgents.length
      ? [`  agents closed (name already open): ${result.skippedAgents.join(', ')}`]
      : []),
    `  events moved: ${result.movedEvents}`,
    `  Main line moved: ${result.movedTable ? 'yes' : 'no'}`,
  ];
  io.stdout(`${lines.join('\n')}\n`);
}

export function sessionsRename(carnet: Carnet, reference: string, name: string, io: Io): void {
  const session = carnet.sessions.rename(findSession(carnet, reference).id, name);
  io.stdout(
    `renamed to ${session.name}; rucher resume ${session.name} gives Claude the same title\n`,
  );
}

export function sessionsPromote(
  carnet: Carnet,
  reference: string,
  name: string | undefined,
  io: Io,
): void {
  const session = carnet.sessions.promote(findSession(carnet, reference).id, name);
  io.stdout(`${label(session)} is now active\n`);
}

export function sessionsPin(carnet: Carnet, reference: string, io: Io): void {
  const session = carnet.sessions.pin(findSession(carnet, reference).id);
  refreshStatusLine(carnet, session.id, io.env);
  io.stdout(`pinned ${label(session)}\n`);
}

export function sessionsUnpin(carnet: Carnet, reference: string, io: Io): void {
  const session = carnet.sessions.unpin(findSession(carnet, reference).id);
  refreshStatusLine(carnet, session.id, io.env);
  io.stdout(`unpinned ${label(session)}\n`);
}

export function sessionsDemote(carnet: Carnet, reference: string, io: Io): void {
  const session = carnet.sessions.demote(findSession(carnet, reference).id);
  io.stdout(`${label(session)} is now temp, cleaned by rucher sessions clean once idle\n`);
}

function droppedLines(dropped: { transcripts: string[] }, purge: boolean | undefined): string {
  if (!purge) return '';
  if (dropped.transcripts.length === 0) return '  no transcript found\n';
  return dropped.transcripts.map((file) => `  deleted ${file}\n`).join('');
}

export interface ArchiveOptions {
  purge?: boolean | undefined;
}

export function sessionsArchive(
  carnet: Carnet,
  reference: string,
  io: Io,
  options: ArchiveOptions = {},
): void {
  const session = findSession(carnet, reference);
  if (options.purge && session.status === 'running') {
    throw new CliError(
      `Session ${label(session)} is running`,
      'archive it with --purge once it has ended',
    );
  }
  const archived = archiveSession(carnet, session.id, {
    purge: options.purge,
    report: (line) => io.stdout(`${line}\n`),
  });
  io.stdout(`archived ${label(session)}\n${droppedLines(archived, options.purge)}`);
}

export interface CleanOptions {
  purge?: boolean | undefined;
  dryRun?: boolean | undefined;
  force?: boolean | undefined;
  isAlive?: ((processId: number) => boolean) | undefined;
}

export function sessionsClean(carnet: Carnet, io: Io, options: CleanOptions = {}): void {
  if (!options.dryRun) {
    for (const session of carnet.sessions.resetDead(options.isAlive ?? processAlive)) {
      io.stdout(`${label(session)} was marked running but its process is gone: now idle\n`);
    }
  }
  const aged = carnet.sessions.aged();
  const live = carnet.sessions.agedLive();
  if (aged.length === 0 && live.length === 0) io.stdout('no session reached the archive age\n');
  for (const session of live) io.stdout(`skipped ${label(session)}: its process still runs\n`);
  for (const session of aged) {
    if (options.dryRun) {
      io.stdout(
        `would archive ${label(session)}${options.purge ? ' and delete its transcript' : ''}\n`,
      );
      continue;
    }
    // Pinned since the list was read.
    if (carnet.sessions.require(session.id).pinnedAt !== null) {
      io.stdout(`skipped ${label(session)}: pinned\n`);
      continue;
    }
    try {
      const archived = carnet.sessions.drop(session.id, { purge: options.purge });
      io.stdout(`archived ${label(session)}\n${droppedLines(archived, options.purge)}`);
    } catch (error) {
      if (!(error instanceof RucherError)) throw error;
      if (error.code === 'OUTSIDE_COPY') {
        io.stdout(`kept ${label(session)}: ${error.message}\n`);
      } else if (error.code === 'SESSION_NOT_IDLE') {
        io.stdout(`skipped ${label(session)}: not idle\n`);
      } else throw error;
    }
  }
  if (options.purge && !options.dryRun) {
    const archived = carnet.sessions.list({ includeTemp: true, includeArchived: true });
    for (const session of archived.filter((listed) => listed.archivedAt !== null)) {
      try {
        const transcripts = carnet.sessions.purgeTranscripts(session.id);
        if (transcripts.length === 0) continue;
        io.stdout(`purged ${label(session)}\n${droppedLines({ transcripts }, true)}`);
      } catch (error) {
        if (!(error instanceof RucherError) || error.code !== 'OUTSIDE_COPY') throw error;
        io.stdout(`kept ${label(session)}: ${error.message}\n`);
      }
    }
  }
  gitCleanup(carnet, (line) => io.stdout(`${line}\n`), {
    force: options.force,
    dryRun: options.dryRun,
  });
}
