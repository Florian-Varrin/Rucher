import { type Job, type Permission, sanitizeNote } from '@rucher/carnet';
import { type PermissionAct, RucherError } from '@rucher/protocol';
import {
  permissionCancelled,
  permissionGiven,
  permissionJobOver,
  permissionNotTyped,
  permissionWhichJob,
} from '@rucher/render';
import { runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { jobEnded } from './job-end.ts';

const spaced = (text: string) =>
  text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim();

const sentence = (words: string) => spaced(words).replace(/[\s.!]+$/, '');

// What is pasted or quoted is not said. It leaves a mark, which ends no sentence.
const PASTED = [
  /(```|~~~)[\s\S]*?(\1|(?![\s\S]))/g,
  /^(?: {4}|\t| *>).*$/gm,
  /"[^"]*("|$)/g,
  /“[^”]*(”|$)/g,
  /«[^»]*(»|$)/g,
  /`[^`]*(`|$)/g,
  /(?<![\p{L}\p{N}])['‘](?=\S)[\s\S]*?(?<=\S)['’](?![\p{L}\p{N}])/gu,
];

const said = (text: string) =>
  spaced(PASTED.reduce((left, pasted) => left.replace(pasted, '\u0000'), text));

const MARKER = /^(?:[-*•]|\d+[.)])$/;
const ITEM = /^(?:[-*•]|\d+[.)]) /;

// Whether a sentence may start after `before`. A line goes on unless what precedes it ended.
function starts(before: string): boolean {
  const lines = before.split('\n');
  const head = lines.pop()!.trim();
  if (head && !MARKER.test(head)) return /[.!?]$/.test(head);
  let blank = false;
  for (let line = lines.pop(); line !== undefined; line = lines.pop()) {
    if (!line) blank = true;
    // An item answers to what introduces its list.
    else if (head && ITEM.test(line)) continue;
    else return blank ? !/[:,]$/.test(line) : /[.!?]$/.test(line);
  }
  return true;
}

const ENDS = /^ ?($|[.!]|\n(\n|(?:[-*•]|\d+[.)]) ))/;

// The whole of one or several sentences: a fragment may mean the opposite of its sentence.
function holds(text: string, quote: string): boolean {
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    if (starts(text.slice(0, at)) && ENDS.test(text.slice(at + quote.length))) return true;
  }
  return false;
}

/**
 * The message the user typed these words in. None older than the last end of a permission with them,
 * or than the end of a job over before this one, nor one a permission already ended on.
 */
function typedIn(
  carnet: Carnet,
  session: string,
  words: string,
  job?: number | null,
): string | undefined {
  const quote = sentence(words);
  if (!quote || quote.includes('?')) return undefined;
  const ended = carnet.permissions.list(session).filter((one) => one.ended);
  const spent = new Set(ended.map((one) => one.message));
  const cuts = ended.filter((one) => sentence(one.words) === quote).map((one) => one.endedAt!);
  if (job !== undefined) cuts.push(carnet.permissions.lastEndBefore(session, job) ?? '');
  const after = cuts.sort().at(-1) ?? '';
  return carnet.queue
    .typed(session)
    .find(
      (message) => message.at > after && !spent.has(message.id) && holds(said(message.text), quote),
    )?.id;
}

/** Whether these are the words of a permission that ended and that the user has not said again. */
export function lapsedWords(carnet: Carnet, session: string, words: string): boolean {
  const quote = sentence(words);
  const ended = carnet.permissions
    .list(session)
    .some((one) => one.ended && sentence(one.words) === quote);
  return ended && typedIn(carnet, session, words) === undefined;
}

/** The permission that lets `act` be made in this job, if one holds. */
export function permissionFor(
  carnet: Carnet,
  session: string,
  job: number | null,
  act: string,
): Permission | undefined {
  return permissionsFor(carnet, session, job, act)[0];
}

export function permissionsFor(
  carnet: Carnet,
  session: string,
  job: number | null,
  act: string,
): Permission[] {
  if (job === null) return [];
  return carnet.permissions
    .list(session)
    .filter((one) => !one.ended && one.job === job && (one.acts as string[]).includes(act));
}

export interface PermissionRequest {
  // None named: the only open job, else the next one opened.
  job?: number | undefined;
  acts: readonly PermissionAct[];
  words: string;
}

// A job over would keep it with nothing left to end it.
function namedJob(carnet: Carnet, session: string, job: number | undefined): number | null {
  const over = ({ id, state }: Job) =>
    state !== 'open' || jobEnded(carnet, session, id) !== undefined;
  if (job !== undefined) {
    const named = carnet.jobs.require(session, job);
    if (over(named)) throw new RucherError('INVALID_STATUS', permissionJobOver(named.id));
    return named.id;
  }
  const open = carnet.jobs.list(session, 'open').filter((one) => !over(one));
  if (open.length > 1) throw new RucherError('INVALID_INPUT', permissionWhichJob);
  return open[0]?.id ?? null;
}

function tellOwner(carnet: Carnet, session: string, job: number, text: string): void {
  carnet.mainContext.enqueue(session, { kind: 'gesture.answered', data: { job, text } });
}

/** Keeps a lasting request, once its words are found in a message the user typed. */
export function givePermission(
  carnet: Carnet,
  session: string,
  request: PermissionRequest,
): Permission {
  if (!runsAgents(carnet, session)) {
    throw new RucherError('INTERFACE_MISMATCH', permissionNotTyped);
  }
  const job = namedJob(carnet, session, request.job);
  const words = request.words.trim();
  const held = carnet.permissions
    .list(session)
    .find(
      (one) =>
        !one.ended &&
        one.job === job &&
        sentence(one.words) === sentence(words) &&
        request.acts.every((act) => one.acts.includes(act)),
    );
  if (held) return held;
  const message = typedIn(carnet, session, words, job);
  if (message === undefined) throw new RucherError('INVALID_INPUT', permissionNotTyped);
  const given = carnet.permissions.add(session, {
    job,
    acts: [...new Set(request.acts)],
    words,
    message,
  });
  const text = permissionGiven(given);
  carnet.events.log(session, {
    type: 'gesture',
    note: sanitizeNote(text),
    payload: { permission: given.id },
  });
  if (job !== null && carnet.jobs.require(session, job).owner === 'orchestrator') {
    tellOwner(carnet, session, job, text);
  }
  return given;
}

/** The user takes a permission back. */
export function withdrawPermission(carnet: Carnet, session: string, id: number): void {
  const gone = carnet.permissions.cancel(session, id);
  const text = permissionCancelled(gone);
  carnet.events.log(session, {
    type: 'gesture',
    note: sanitizeNote(text),
    payload: { permission: id },
  });
  if (gone.job !== null) tellOwner(carnet, session, gone.job, text);
}
