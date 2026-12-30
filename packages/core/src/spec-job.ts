import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod/v4';
import { basename, resolve } from 'node:path';
import { type Agent } from '@rucher/carnet';
import {
  type LooseSpecEntry,
  type LooseSpecIndex,
  parseSpecIndex,
  readSpecIndexLoosely,
  SPEC_INDEX_FILE,
  specIndexComments,
} from '@rucher/config';
import {
  kindDefOf,
  RucherError,
  type SpecEntry,
  SpecEntryFileSchema,
  type SpecIndex,
  type SpecLaunch,
  SpecLaunchSchema,
} from '@rucher/protocol';
import {
  specChangedText,
  specCommentsLostText,
  specDroppedText,
  specMissionText,
  specPendingText,
  specRebasedText,
  specRefusedText,
  specTakenText,
  specUnreadableText,
  type SpecMission,
} from '@rucher/render';
import { exists, expandHome, lstat, realPathStrict, stat, writeFileAtomic } from '@rucher/system';
import type { Carnet } from './carnet.ts';
import { extractSection, readReport } from './report.ts';
import { checkSpecText, holderKey, readInside } from './specs.ts';

export const SPEC_KIND = 'spec-index';

export interface SpecJob extends SpecMission {
  attach?: string | undefined;
  // The index as it was when the agent started; null without one.
  base: string | null;
  byHand?: ByHand | undefined;
}

// What the file holds, or no longer holds, because of a change made while an agent was on it.
interface ByHand {
  entries: string[];
  removed: string[];
  ignored: string[];
  unignored: string[];
}

export interface SpecAccepted {
  agent: string;
  file: string;
  entries: number;
  attached?: string | undefined;
}

export const isSpecAgent = (agent: Agent): boolean =>
  agent.role !== 'orchestrator' && kindDefOf(agent).root === SPEC_KIND;

const fileOf = ({ folder, indexFile }: { folder: string; indexFile: string }) =>
  resolve(folder, indexFile);

function isLink(path: string): boolean {
  try {
    return lstat(path).isSymbolicLink();
  } catch {
    return false;
  }
}

// A linked index is written where it points to, so the target has to be an index too.
function indexTarget(folder: string, indexFile: string): string {
  const file = resolve(folder, indexFile);
  if (!isLink(file)) return file;
  if (!exists(file)) throw new RucherError('INVALID_SPEC', `${file} is a link to no file`);
  const target = realPathStrict(file);
  if (!/\.ya?ml$/i.test(target)) {
    throw new RucherError('INVALID_SPEC', `${file} is a link to ${target}, which is no YAML file`);
  }
  return target;
}

function readIndex(folder: string, indexFile: string): string | null {
  return exists(indexTarget(folder, indexFile)) ? readInside(folder, indexFile) : null;
}

function parsed(text: string | null, file: string): SpecIndex | undefined {
  if (text === null) return undefined;
  try {
    return parseSpecIndex(text, file);
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    return undefined;
  }
}

/** What an agent is to index, read from the folder as it is now. */
export function specJob(carnet: Carnet, input: SpecLaunch): SpecJob {
  const read = SpecLaunchSchema.safeParse(input);
  if (!read.success) {
    throw new RucherError('INVALID_SPEC', `spec: ${z.prettifyError(read.error)}`);
  }
  if (!/^[/~]/.test(input.folder)) {
    throw new RucherError('INVALID_SPEC', `The folder is an absolute or ~ path: ${input.folder}`);
  }
  const folder = resolve(expandHome(input.folder, carnet.env));
  const indexFile = input.index ?? SPEC_INDEX_FILE;
  if (/[/\\]/.test(indexFile) || indexFile === '..') {
    throw new RucherError('INVALID_SPEC', `The index is a file at the root: ${indexFile}`);
  }
  if (!stat(folder)?.isDirectory())
    throw new RucherError('INVALID_SPEC', `No spec folder ${folder}`);
  const base = readIndex(folder, indexFile);
  const job = { folder, indexFile, attach: input.attach, base };
  const whole = { ...job, ids: null, problems: [], leftOut: false };
  if (base === null) return whole;
  let checked: ReturnType<typeof checkSpecText>;
  try {
    checked = checkSpecText(folder, indexFile, base);
  } catch (error) {
    if (!(error instanceof RucherError) || error.code !== 'CONFIG_INVALID') throw error;
    return { ...whole, problems: [error.message] };
  }
  const known = checked.index.entries.map((entry) => entry.id);
  const asked = input.entries ?? [];
  const unknown = asked.filter((id) => !known.includes(id));
  if (unknown.length) {
    throw new RucherError(
      'SPEC_NOT_FOUND',
      `No spec entry ${unknown.join(', ')}: ${known.join(', ') || 'the index has none'}`,
    );
  }
  if (asked.length) return { ...job, ids: asked, problems: [], leftOut: false };
  const errors = checked.problems.filter((problem) => problem.severity === 'error');
  const unlisted = checked.problems.flatMap((problem) => problem.unlisted ?? []);
  const outdated = carnet.specs.outdated({ path: folder, indexFile });
  const ids = [...new Set([...errors.flatMap((one) => one.id ?? []), ...outdated])];
  if (!ids.length && !unlisted.length) {
    throw new RucherError(
      'INVALID_SPEC',
      `Nothing to redo in ${fileOf(job)}: name the entries to regenerate them anyway`,
    );
  }
  const problems = [
    ...errors.map((problem) => problem.message),
    ...unlisted.map((path) => `${path}: not in the index`),
  ];
  return { ...job, ids, problems, leftOut: unlisted.length > 0 };
}

export const specMission = (job: SpecJob): string => specMissionText(job);

/** Names a launch given only its folder. */
export function specName(carnet: Carnet, session: string, folder: string): string {
  const words = basename(folder)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const base = [...words.slice(0, 3), 'index'].join('-');
  const taken = new Set(carnet.agents.list(session).map((agent) => agent.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

/** Refused while an agent of the workspace is still on the same index. */
export function refuseSecondSpecAgent(carnet: Carnet, job: SpecJob): void {
  const file = fileOf(job);
  const keyOf = ({ folder, indexFile }: SpecJob) => holderKey({ path: folder, indexFile });
  const key = keyOf(job);
  for (const { id } of carnet.sessions.list({ includeTemp: true, includeArchived: true })) {
    for (const agent of carnet.agents.list(id)) {
      if (!isSpecAgent(agent)) continue;
      const other = carnet.events.specRequested(agent.id) as SpecJob | undefined;
      if (!other || keyOf(other) !== key) continue;
      throw new RucherError(
        'AGENT_EXISTS',
        specTakenText(agent.name, file, agent.status === 'running'),
      );
    }
  }
}

export function keepSpecJob(carnet: Carnet, agent: Agent, job: SpecJob): void {
  carnet.events.log(agent.session, {
    type: 'spec_requested',
    agent: agent.name,
    agentId: agent.id,
    payload: job,
  });
}

export function specJobOf(carnet: Carnet, agent: Agent): SpecJob {
  const job = carnet.events.specRequested(agent.id) as SpecJob | undefined;
  if (!job) throw new RucherError('INVALID_SPEC', `${agent.name} was given no spec folder`);
  return job;
}

function handedText(report: string | undefined): string {
  const section = report === undefined ? undefined : extractSection(report, ['index']);
  const blocks = [...(section ?? '').matchAll(/^```ya?ml[^\S\n]*\n([\s\S]*?)^```[^\S\n]*$/gm)];
  if (blocks.length !== 1) {
    throw new RucherError(
      'INVALID_SPEC',
      specRefusedText(['the report needs one `## Index` section holding one yaml block']),
    );
  }
  return blocks[0]![1]!;
}

// What the request did not name stays as it was, in its place.
function outsideRequest(job: SpecJob, before: SpecIndex, after: SpecIndex): string[] {
  const asked = new Set(job.ids);
  const now = new Map(after.entries.map((entry) => [entry.id, entry]));
  const removed = new Set([...asked].filter((id) => !now.has(id)));
  const comparable = (entry: SpecEntry) => ({
    ...entry,
    depends: entry.depends.filter((id) => !removed.has(id)),
  });
  const problems: string[] = [];
  const kept = before.entries.filter((entry) => !asked.has(entry.id));
  for (const entry of kept) {
    const found = now.get(entry.id);
    if (!found) problems.push(`${entry.id}: removed, and not asked for`);
    else if (!isDeepStrictEqual(comparable(entry), comparable(found))) {
      problems.push(`${entry.id}: changed, and not asked for`);
    }
  }
  const known = new Set(before.entries.map((entry) => entry.id));
  if (!job.leftOut) {
    for (const entry of after.entries) {
      if (!known.has(entry.id)) problems.push(`${entry.id}: added, and not asked for`);
    }
  }
  const order = after.entries.map((entry) => entry.id).filter((id) => !asked.has(id));
  const expected = kept.map((entry) => entry.id).filter((id) => now.has(id));
  if (
    !isDeepStrictEqual(
      order.filter((id) => known.has(id)),
      expected,
    )
  ) {
    problems.push('the entries not asked for are in another order');
  }
  const ignored = after.ignore ?? [];
  const lost = (before.ignore ?? []).some((path) => !ignored.includes(path));
  if (lost || (!job.leftOut && ignored.length !== (before.ignore ?? []).length)) {
    problems.push('ignore: changed, and not asked for');
  }
  return problems;
}

function byPath<Entry extends { path: string }>(entries: readonly Entry[]): Map<string, Entry> {
  return new Map(entries.map((entry) => [entry.path, entry]));
}

// An entry written by hand may lack what an index requires: filling it in alters nothing.
function keptAs(theirs: LooseSpecEntry, mine: SpecEntry): boolean {
  if (SpecEntryFileSchema.safeParse(theirs.written).success) {
    return isDeepStrictEqual(theirs.filled, { ...mine });
  }
  const found: Record<string, unknown> = mine;
  return Object.entries(theirs.written).every(([key, value]) =>
    isDeepStrictEqual(value, found[key]),
  );
}

function lostByHand(job: SpecJob, after: SpecIndex): string[] {
  const { byHand } = job;
  if (!byHand || job.base === null) return [];
  const theirs = byPath(readSpecIndexLoosely(job.base).entries);
  const mine = byPath(after.entries);
  const ignored = new Set(after.ignore ?? []);
  return [
    ...byHand.entries.flatMap((path) => {
      const found = mine.get(path);
      if (found && keptAs(theirs.get(path)!, found)) return [];
      const what = found ? 'altered' : 'lost';
      return [`${path}: ${what}, and changed by hand: keep it as the file has it`];
    }),
    ...byHand.removed
      .filter((path) => mine.has(path))
      .map((path) => `${path}: added back, and removed by hand`),
    ...byHand.ignored
      .filter((path) => !ignored.has(path))
      .map((path) => `ignore ${path}: lost, and added by hand`),
    ...byHand.unignored
      .filter((path) => ignored.has(path))
      .map((path) => `ignore ${path}: added back, and removed by hand`),
  ];
}

// Added up over every send back: what was once changed by hand stays so.
function changesByHand(
  earlier: ByHand | undefined,
  before: LooseSpecIndex | undefined,
  now: LooseSpecIndex,
): ByHand {
  const was = byPath(before?.entries ?? []);
  const is = byPath(now.entries);
  const edited = now.entries
    .filter((entry) => !isDeepStrictEqual(was.get(entry.path)?.written, entry.written))
    .map((entry) => entry.path);
  const wasIgnored = before?.ignore ?? [];
  const nowIgnored = now.ignore;
  const union = (...lists: Iterable<string>[]) => [...new Set(lists.flatMap((list) => [...list]))];
  return {
    entries: union(earlier?.entries ?? [], edited).filter((path) => is.has(path)),
    removed: union(earlier?.removed ?? [], was.keys()).filter((path) => !is.has(path)),
    ignored: union(
      earlier?.ignored ?? [],
      nowIgnored.filter((path) => !wasIgnored.includes(path)),
    ).filter((path) => nowIgnored.includes(path)),
    unignored: union(earlier?.unignored ?? [], wasIgnored).filter(
      (path) => !nowIgnored.includes(path),
    ),
  };
}

/** The index in a report, refused unless it fits the folder and the request. */
export function checkSpecHandIn(job: SpecJob, report: string | undefined): [string, SpecIndex] {
  const text = handedText(report);
  let checked: ReturnType<typeof checkSpecText>;
  try {
    checked = checkSpecText(job.folder, job.indexFile, text, 'the yaml block');
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    throw new RucherError('INVALID_SPEC', specRefusedText([error.message]));
  }
  const before = parsed(job.base, fileOf(job));
  const scoped = before && job.ids !== null ? before : undefined;
  const held = new Set(job.byHand?.entries);
  const asked = new Set(job.ids);
  const untouched = new Set([
    ...(scoped?.entries ?? []).filter((entry) => !asked.has(entry.id)).map((entry) => entry.id),
    ...checked.index.entries.filter((entry) => held.has(entry.path)).map((entry) => entry.id),
  ]);
  const revision = job.base === null ? undefined : readSpecIndexLoosely(job.base).revision;
  const problems = [
    // An entry nobody asked to redo may be wrong already: it stays.
    ...checked.problems
      .filter((one) => one.severity === 'error' && !untouched.has(one.id!))
      .map((one) => one.message),
    ...(scoped ? outsideRequest(job, scoped, checked.index) : []),
    ...lostByHand(job, checked.index),
    ...(revision !== undefined && checked.index.revision === undefined
      ? ['revision: dropped, and the index has one']
      : []),
  ];
  if (problems.length) throw new RucherError('INVALID_SPEC', specRefusedText(problems));
  return [text, checked.index];
}

// The very index handed in is an accept that stopped after writing, not someone's change.
function changedSinceStart(job: SpecJob, handed: string): boolean {
  const current = readIndex(job.folder, job.indexFile);
  return current !== job.base && current !== handed;
}

export interface SpecPending {
  text: string;
  // Why it cannot be accepted as it stands.
  blocked?: string | undefined;
  // What accepting loses.
  notes: string[];
}

function changedText(job: SpecJob): string {
  const current = readIndex(job.folder, job.indexFile);
  const readable = current === null || readSpecIndexLoosely(current).whole;
  return readable ? specChangedText(fileOf(job)) : specUnreadableText(fileOf(job));
}

function lossNotes(job: SpecJob, handed: string, index: SpecIndex): string[] {
  if (job.base === null) return [];
  const listed = byPath(index.entries);
  const dropped = readSpecIndexLoosely(job.base)
    .entries.map((entry) => entry.path)
    .filter((path) => !listed.has(path));
  const comments = specIndexComments(handed);
  const lost = specIndexComments(job.base).filter((comment) => {
    const at = comments.indexOf(comment);
    if (at >= 0) comments.splice(at, 1);
    return at < 0;
  });
  return [
    ...(dropped.length ? [specDroppedText(dropped)] : []),
    ...(lost.length ? [specCommentsLostText(lost)] : []),
  ];
}

/** What waits for the user on a spec-index agent. */
export function specPending(carnet: Carnet, agent: Agent): SpecPending {
  const job = specJobOf(carnet, agent);
  const file = fileOf(job);
  try {
    const [handed, index] = checkSpecHandIn(job, readReport(agent.reportPath));
    const pending = {
      text: specPendingText(file, job.ids, index.entries.length),
      notes: lossNotes(job, handed, index),
    };
    return changedSinceStart(job, handed) ? { ...pending, blocked: changedText(job) } : pending;
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    return { text: file, blocked: error.message, notes: [] };
  }
}

/** Writes the index handed in, attaches its folder and closes the agent. */
export function acceptSpecIndex(carnet: Carnet, session: string, name: string): SpecAccepted {
  const agent = carnet.agents.require(session, name);
  if (!isSpecAgent(agent) || agent.status === 'closed' || agent.status === 'running') {
    throw new RucherError('INVALID_STATUS', `${name} has no index waiting`);
  }
  const job = specJobOf(carnet, agent);
  const file = fileOf(job);
  const [text, index] = checkSpecHandIn(job, readReport(agent.reportPath));
  if (changedSinceStart(job, text)) {
    throw new RucherError('SPEC_CHANGED', changedText(job));
  }
  const { attach } = job;
  const toAgent = attach && attach !== 'session' && attach !== 'workspace' ? attach : undefined;
  // Refused before the file is written, not after.
  if (toAgent && carnet.agents.require(session, toAgent).status === 'closed') {
    throw new RucherError('INVALID_SPEC', `${toAgent} is closed: the folder cannot be attached`);
  }
  writeFileAtomic(indexTarget(job.folder, job.indexFile), text);
  const input = { path: job.folder, index: job.indexFile };
  if (attach === 'workspace') carnet.specs.attachToWorkspace(input);
  else if (attach) carnet.specs.add(session, { ...input, agent: toAgent });
  carnet.agents.drop(session, name);
  return { agent: name, file, entries: index.entries.length, attached: attach };
}

function lastHanded(agent: Agent): string | undefined {
  try {
    return handedText(readReport(agent.reportPath));
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    return undefined;
  }
}

/** A send back starts again from the index as it is now. */
export function rebaseSpecJob(carnet: Carnet, agent: Agent, words: string): string {
  const job = specJobOf(carnet, agent);
  const base = readIndex(job.folder, job.indexFile);
  if (base === job.base) return words;
  const now = base === null ? undefined : readSpecIndexLoosely(base);
  // Nothing of a text that cannot be read could be kept: it stays a change since the start.
  if (now && !now.whole) return words;
  const before = job.base === null ? undefined : readSpecIndexLoosely(job.base);
  // What an accept wrote before it stopped is the agent's own.
  const own = base !== null && base === lastHanded(agent);
  const byHand = own ? job.byHand : now && changesByHand(job.byHand, before, now);
  keepSpecJob(carnet, agent, { ...job, base, byHand });
  return `${specRebasedText(fileOf(job))}\n\n${words}`;
}
