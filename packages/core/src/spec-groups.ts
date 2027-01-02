import {
  type Agent,
  type Ctx,
  getAgentById,
  getSession,
  listAgents,
  listAttachedSpecFolders,
  listDetachedSpecs,
  listSpecFolders,
  listSpecReads,
  markDetachedSpecRemoved,
  restoreDetachedSpec,
  type DetachedSpecRow,
} from '@rucher/carnet';
import { SPEC_INDEX_FILE } from '@rucher/config';
import {
  RucherError,
  type SpecGroup,
  type SpecGroupLine,
  type SpecHolder,
  type SpecLineAction,
  type SpecPlace,
} from '@rucher/protocol';
import { expandHome, realPathStrict, stat } from '@rucher/system';
import { basename, dirname, resolve } from 'node:path';
import { taskBriefOf } from './task-brief.ts';
import {
  attachSpecFolder,
  attachWorkspaceSpecFolder,
  specFolderEntries,
  specPanel,
  spellingKey,
  type SpecFolderInput,
  type SpecOwner,
  type SpecPanelFolder,
  workspaceFolders,
} from './specs.ts';
import { loadWorkspace } from './workspace/workspace.ts';

function liveWorkspace(owner: SpecOwner) {
  if (!owner.workspace) return null;
  try {
    return loadWorkspace(owner.workspace.name, owner.env);
  } catch {
    return owner.workspace;
  }
}

export interface SpecGroupsInput {
  sessions: readonly string[];
  session?: string | undefined;
}

const folderName = (path: string) => basename(path.replace(/[/\\]+$/, '')) || path;

function resolved(path: string, env: NodeJS.ProcessEnv): string {
  return resolve(expandHome(path, env));
}

function realFolder(path: string, env: NodeJS.ProcessEnv): string {
  const absolute = resolved(path, env);
  return stat(absolute) ? realPathStrict(absolute) : absolute;
}

function missingFolder(path: string, env: NodeJS.ProcessEnv): boolean {
  return !stat(resolved(path, env))?.isDirectory();
}

function namesOf(paths: readonly string[], env: NodeJS.ProcessEnv): Map<string, string> {
  const reals = new Map(paths.map((path) => [path, realFolder(path, env)]));
  const byName = new Map<string, Set<string>>();
  for (const real of reals.values()) {
    const name = folderName(real);
    const set = byName.get(name) ?? new Set<string>();
    set.add(real);
    byName.set(name, set);
  }
  const names = new Map<string, string>();
  for (const [path, real] of reals) {
    const name = folderName(real);
    names.set(
      path,
      (byName.get(name)?.size ?? 0) > 1 ? `${folderName(dirname(real))}/${name}` : name,
    );
  }
  return names;
}

// A session can have moved to another workspace since.
function sessionOpen(owner: SpecOwner, id: string | null | undefined): boolean {
  if (!id) return false;
  const session = getSession(owner.ctx, id);
  return session?.archivedAt === null && session.workspace === owner.workspace?.name;
}

function agentOpen(ctx: Ctx, session: string, name: string | null): Agent | undefined {
  if (!name) return undefined;
  return listAgents(ctx, session).find((agent) => agent.name === name);
}

function placeOf(ctx: Ctx, holder: SpecHolder): SpecPlace {
  if (holder.level === 'workspace') return { level: 'workspace' };
  const sessionName = holder.session
    ? (getSession(ctx, holder.session)?.name ?? holder.session)
    : undefined;
  return {
    level: holder.level,
    session: holder.session,
    ...(sessionName && { sessionName }),
    ...(holder.agent && { agent: holder.agent }),
  };
}

function wasOf(row: DetachedSpecRow): string {
  if (row.place === 'workspace') return 'workspace';
  if (row.place === 'agent') {
    return [row.sessionName, row.agentName].filter(Boolean).join(' · ') || 'agent';
  }
  return row.sessionName ?? 'session';
}

function attachedActions(
  place: SpecPlace,
  session: string | undefined,
  onSession: boolean,
  onWorkspace: boolean,
  missing: boolean,
): SpecLineAction[] {
  if (missing) return ['detach'];
  const actions: SpecLineAction[] = [];
  if (session && !onSession) actions.push('moveToSession');
  if (place.level !== 'workspace' && !onWorkspace) actions.push('moveToWorkspace');
  actions.push('detach');
  return actions;
}

function line(
  folder: string,
  indexFile: string,
  name: string,
  place: SpecPlace,
  actions: SpecLineAction[],
  extra: Partial<SpecGroupLine> = {},
): SpecGroupLine {
  return { folder, indexFile, name, place, actions, ...extra };
}

function sameFolder(
  owner: SpecOwner,
  a: { path: string; indexFile: string },
  b: { path: string; indexFile: string },
): boolean {
  return spellingKey(a, owner.env) === spellingKey(b, owner.env);
}

// The folders detached and attached nowhere, each once under its latest row.
function detachedFolders(owner: SpecOwner, sessions: readonly string[]): DetachedSpecRow[] {
  const workspace = owner.workspace?.name;
  if (!workspace) return [];
  const held = new Set(
    [
      ...workspaceFolders(liveWorkspace(owner), owner.env),
      ...sessions.flatMap((session) => listAttachedSpecFolders(owner.ctx, session)),
    ].map((folder) => spellingKey(folder, owner.env)),
  );
  const rows = new Map<string, DetachedSpecRow>();
  for (const row of listDetachedSpecs(owner.ctx, workspace)
    .filter((candidate) => candidate.removedAt === null)
    .sort((a, b) => a.detachedAt.localeCompare(b.detachedAt))) {
    const key = spellingKey(row, owner.env);
    if (!held.has(key)) rows.set(key, row);
  }
  return [...rows.values()];
}

interface HeldFolder {
  path: string;
  indexFile: string;
  level: 'workspace' | 'session' | 'agent';
  session?: string | undefined;
  agent?: string | undefined;
}

function attachmentsOf(owner: SpecOwner, agent: Agent): HeldFolder[] {
  const workspace = workspaceFolders(liveWorkspace(owner), owner.env).map((folder) => ({
    path: folder.path,
    indexFile: folder.indexFile,
    level: 'workspace' as const,
  }));
  const attached = listSpecFolders(owner.ctx, agent.session, agent.id).map((row) => ({
    path: row.path,
    indexFile: row.indexFile,
    level: row.agentId === null ? ('session' as const) : ('agent' as const),
    session: agent.session,
    ...(row.agentId === null ? {} : { agent: agent.name }),
  }));
  return [...workspace, ...attached];
}

function holdsFolder(
  owner: SpecOwner,
  agent: Agent,
  folder: { path: string; indexFile: string },
): boolean {
  return attachmentsOf(owner, agent).some((item) => sameFolder(owner, item, folder));
}

function readFolder(
  owner: SpecOwner,
  agent: Agent,
  folder: { path: string; indexFile: string },
): boolean {
  return listSpecReads(owner.ctx, agent.session, agent.id).some((read) =>
    sameFolder(owner, { path: read.folder, indexFile: read.indexFile }, folder),
  );
}

function briefHolds(
  owner: SpecOwner,
  agent: Agent,
  folder: { path: string; indexFile: string },
): boolean {
  if (!holdsFolder(owner, agent, folder)) return false;
  const refs = taskBriefOf(owner.ctx, agent).refs ?? [];
  const path = resolved(folder.path, owner.env);
  const entries = specFolderEntries(owner, path, folder.indexFile) ?? [];
  const ids = new Set(entries.map((entry) => entry.id));
  // An id the agent read in another folder it has is that folder's piece.
  for (const read of listSpecReads(owner.ctx, agent.session, agent.id)) {
    const from = { path: read.folder, indexFile: read.indexFile };
    if (!sameFolder(owner, from, folder) && holdsFolder(owner, agent, from)) ids.delete(read.entry);
  }
  return refs.some((ref) => {
    if (/^([~/\\]|[a-z][\w+.-]*:[/\\])/i.test(ref)) return false;
    const [id] = ref.split('#');
    return id !== undefined && ids.has(id);
  });
}

function losingAgents(
  owner: SpecOwner,
  sessions: readonly string[],
  folder: { path: string; indexFile: string },
  after: (agent: Agent) => boolean,
): string[] {
  const names: string[] = [];
  for (const session of sessions) {
    for (const agent of listAgents(owner.ctx, session)) {
      if (!holdsFolder(owner, agent, folder)) continue;
      if (after(agent)) continue;
      if (readFolder(owner, agent, folder) || briefHolds(owner, agent, folder))
        names.push(agent.name);
    }
  }
  return names;
}

export function refuseLosingSpec(
  owner: SpecOwner,
  sessions: readonly string[],
  folder: { path: string; indexFile: string },
  after: (agent: Agent) => boolean,
  confirm?: boolean,
): void {
  if (confirm) return;
  const agents = losingAgents(owner, sessions, folder, after);
  if (!agents.length) return;
  throw new RucherError(
    'SPEC_IN_USE',
    `Running agents would lose this spec: ${agents.join(', ')}`,
    undefined,
    { agents },
  );
}

// For an item already known to be the folder.
function drops(item: HeldFolder, drop: SpecHolder, agent: Agent): boolean {
  if (drop.level === 'workspace') return item.level === 'workspace';
  if (drop.level === 'session') return item.level === 'session' && item.session === drop.session;
  return (
    item.level === 'agent' &&
    item.session === drop.session &&
    item.agent === drop.agent &&
    agent.session === drop.session
  );
}

function gains(agent: Agent, add: SpecHolder | undefined): boolean {
  if (!add) return false;
  if (add.level === 'workspace') return true;
  if (add.level === 'session' && add.session === agent.session) return true;
  if (add.level === 'agent' && add.session === agent.session && add.agent === agent.name)
    return true;
  return false;
}

export function specWouldKeep(
  owner: SpecOwner,
  agent: Agent,
  folder: { path: string; indexFile: string },
  drop: SpecHolder,
  add?: SpecHolder,
): boolean {
  const kept = attachmentsOf(owner, agent).some(
    (item) => sameFolder(owner, item, folder) && !drops(item, drop, agent),
  );
  if (kept) return true;
  return gains(agent, add);
}

export function specGroups(
  owner: SpecOwner,
  input: SpecGroupsInput,
  panel: readonly SpecPanelFolder[] = specPanel(owner, input.sessions),
): SpecGroup[] {
  const { sessions, session } = input;
  const detached = detachedFolders(owner, sessions);
  const shared = new Map(
    workspaceFolders(liveWorkspace(owner), owner.env).map((folder) => [
      spellingKey(folder, owner.env),
      folder,
    ]),
  );
  const attached = sessions.flatMap((id) => listAttachedSpecFolders(owner.ctx, id));
  const names = namesOf(
    [...shared.values(), ...attached, ...detached].map((folder) => folder.path),
    owner.env,
  );
  const views = new Map(panel.map((folder) => [spellingKey(folder, owner.env), folder]));

  const gone = (path: string) => (missingFolder(path, owner.env) ? { missing: true } : {});

  const sessionLines: SpecGroupLine[] = [];
  const workspaceLines: SpecGroupLine[] = [];
  const otherLines: SpecGroupLine[] = [];

  const onSession = (folder: { path: string; indexFile: string }) =>
    session
      ? listSpecFolders(owner.ctx, session).some((row) => sameFolder(owner, row, folder))
      : false;

  for (const [key, folder] of shared) {
    const place = placeOf(owner.ctx, { level: 'workspace' });
    const view = views.get(key);
    workspaceLines.push(
      line(
        view?.path ?? folder.path,
        folder.indexFile,
        names.get(folder.path) ?? folderName(folder.path),
        place,
        attachedActions(
          place,
          session,
          onSession(folder),
          true,
          missingFolder(folder.path, owner.env),
        ),
        { entries: view?.entries, ...gone(folder.path) },
      ),
    );
  }

  for (const id of sessions) {
    for (const row of listAttachedSpecFolders(owner.ctx, id)) {
      const agent = row.agentId === null ? undefined : getAgentById(owner.ctx, row.agentId)?.name;
      const holder: SpecHolder = agent
        ? { level: 'agent', session: id, agent }
        : { level: 'session', session: id };
      const place = placeOf(owner.ctx, holder);
      const target = session && id === session ? sessionLines : otherLines;
      const view = views.get(spellingKey(row, owner.env));
      target.push(
        line(
          view?.path ?? row.path,
          row.indexFile,
          names.get(row.path) ?? folderName(row.path),
          place,
          attachedActions(
            place,
            session,
            onSession(row),
            shared.has(spellingKey(row, owner.env)),
            missingFolder(row.path, owner.env),
          ),
          { entries: view?.entries, ...gone(row.path) },
        ),
      );
    }
  }

  const detachedLines = detached.map((row) => {
    const missing = missingFolder(row.path, owner.env);
    const actions: SpecLineAction[] = missing ? ['remove'] : ['reattach', 'remove'];
    const listed = missing
      ? undefined
      : specFolderEntries(owner, resolved(row.path, owner.env), row.indexFile);
    return line(
      row.path,
      row.indexFile,
      names.get(row.path) ?? folderName(row.path),
      {
        level: row.place,
        ...(row.sessionId && { session: row.sessionId }),
        ...(row.sessionName && { sessionName: row.sessionName }),
        ...(row.agentName && { agent: row.agentName }),
      },
      actions,
      {
        was: missing ? 'folder missing' : wasOf(row),
        ...(missing && { missing: true }),
        ...(listed && { entries: listed }),
      },
    );
  });

  if (session) {
    return [
      { id: 'session', lines: sessionLines },
      { id: 'workspace', lines: workspaceLines },
      { id: 'sessions', lines: otherLines },
      { id: 'detached', lines: detachedLines },
    ];
  }
  return [
    { id: 'workspace', lines: workspaceLines },
    { id: 'sessions', lines: [...sessionLines, ...otherLines] },
    { id: 'detached', lines: detachedLines },
  ];
}

export function specSummary(
  owner: SpecOwner,
  sessions: readonly string[],
  session?: string,
): { attachedHere: number; fromWorkspace: number; detachedFromHere: number } {
  const workspace = liveWorkspace(owner);
  const fromWorkspace = workspaceFolders(workspace, owner.env).length;
  const attachedHere = session ? listAttachedSpecFolders(owner.ctx, session).length : 0;
  const detached = detachedFolders(owner, sessions);
  const detachedFromHere = session
    ? detached.filter((row) => row.sessionId === session).length
    : detached.length;
  return { attachedHere, fromWorkspace, detachedFromHere };
}

// Every row of a folder, however each one spells it, the latest first.
function rowsOf(owner: SpecOwner, input: SpecFolderInput, removed: boolean): DetachedSpecRow[] {
  const workspace = owner.workspace?.name;
  if (!workspace) throw new RucherError('INVALID_SPEC', 'No workspace');
  const asked = { path: input.path, indexFile: input.index ?? SPEC_INDEX_FILE };
  const rows = listDetachedSpecs(owner.ctx, workspace)
    .filter((row) => (row.removedAt !== null) === removed && sameFolder(owner, row, asked))
    .sort((a, b) => b.detachedAt.localeCompare(a.detachedAt));
  if (!rows.length) {
    const kind = removed ? 'removed' : 'detached';
    throw new RucherError('SPEC_NOT_FOUND', `No ${kind} spec folder ${input.path}`);
  }
  return rows;
}

export function reattachSpec(
  owner: SpecOwner,
  input: SpecFolderInput & { session?: string | undefined },
): { folder: string; place: SpecPlace } {
  const row = rowsOf(owner, input, false)[0]!;
  if (missingFolder(row.path, owner.env)) {
    throw new RucherError('INVALID_SPEC', `No spec folder ${row.path}`);
  }
  const attachInput = { path: row.path, index: row.indexFile };
  const originalOpen = (): SpecPlace | undefined => {
    if (row.place === 'workspace') return { level: 'workspace' };
    if (!sessionOpen(owner, row.sessionId)) return undefined;
    if (row.place === 'session') return { level: 'session', session: row.sessionId! };
    if (row.place === 'agent' && agentOpen(owner.ctx, row.sessionId!, row.agentName)) {
      return { level: 'agent', session: row.sessionId!, agent: row.agentName! };
    }
    return undefined;
  };
  const place = originalOpen() ??
    (row.place === 'agent' && sessionOpen(owner, row.sessionId)
      ? { level: 'session' as const, session: row.sessionId! }
      : undefined) ??
    (sessionOpen(owner, input.session)
      ? { level: 'session' as const, session: input.session! }
      : undefined) ?? { level: 'workspace' as const };

  const attached =
    place.level === 'workspace'
      ? attachWorkspaceSpecFolder(owner, attachInput)
      : attachSpecFolder({ ...owner, session: place.session!, agent: place.agent }, attachInput);
  return { folder: attached.path, place: placeOf(owner.ctx, place) };
}

export function forgetSpec(owner: SpecOwner, input: SpecFolderInput): { folder: string } {
  const rows = rowsOf(owner, input, false);
  owner.write(() => {
    for (const row of rows) {
      markDetachedSpecRemoved(owner.ctx, row.workspace, row.path, row.indexFile);
    }
  });
  return { folder: rows[0]!.path };
}

export function restoreSpec(owner: SpecOwner, input: SpecFolderInput): { folder: string } {
  const rows = rowsOf(owner, input, true);
  owner.write(() => {
    for (const row of rows) {
      restoreDetachedSpec(owner.ctx, row.workspace, row.path, row.indexFile);
    }
  });
  return { folder: rows[0]!.path };
}
