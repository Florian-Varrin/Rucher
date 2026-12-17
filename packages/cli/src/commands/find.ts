import {
  type Carnet,
  formatClock,
  renderAgentLine,
  renderMainLine,
  type SearchHit,
  type SearchResults,
  type Session,
  type SessionMatch,
  shortId,
  SNIPPET_CLOSE,
  SNIPPET_OPEN,
} from '@rucher/carnet';
import { paint, type Paint } from '../color.ts';
import type { Io } from '../io.ts';
import { CliError } from '../session.ts';

export interface FindOptions {
  question?: string | undefined;
  all?: boolean | undefined;
  limit?: number | undefined;
  json?: boolean | undefined;
  reindex?: boolean | undefined;
}

const WAITING_SHOWN = 2;
const EVENTS_SHOWN = 2;

interface Recap {
  main: string;
  waiting: string[];
  waitingCount: number;
  events: string[];
}

// Read when shown, so a resumed session never shows a stale summary.
function recap(carnet: Carnet, session: Session): Recap {
  const view = carnet.status.session(session);
  const events = carnet.events.read(session.id, EVENTS_SHOWN, true);
  return {
    main: renderMainLine(view.main, view.turn),
    waiting: view.waiting.slice(0, WAITING_SHOWN).map((agent) => renderAgentLine(agent)),
    waitingCount: view.waiting.length,
    events: events.map((event) =>
      [formatClock(new Date(event.at)), event.type, event.agent ?? '', event.note ?? '']
        .filter(Boolean)
        .join(' '),
    ),
  };
}

function sessionReference(session: Session): string {
  return session.name ?? shortId(session.id);
}

function resumeHint(carnet: Carnet, session: Session): string {
  const other = session.workspace !== carnet.workspace?.name;
  return `rucher resume ${sessionReference(session)}${other ? ` --ws ${session.workspace}` : ''}`;
}

function day(at: string | null): string {
  return at ? at.slice(0, 10) : '';
}

function hitLabel(hit: SearchHit): string {
  if (hit.source === 'transcript') return `transcript ${day(hit.at)}`.trim();
  if (hit.source === 'event') return `journal ${hit.title}`;
  if (hit.source === 'report' || hit.source === 'agent') return `${hit.source} ${hit.title}`;
  if (hit.source === 'note') return `note ${hit.title}`;
  return hit.source;
}

function flatten(snippet: string): string {
  return snippet.replace(/\s+/g, ' ').trim();
}

// Without colour, the marks stay so the matched words still stand out.
function highlight(snippet: string, colors: Paint, io: Io): string {
  if (!io.color) return flatten(snippet);
  return flatten(snippet).replace(
    new RegExp(`${SNIPPET_OPEN}([^${SNIPPET_CLOSE}]*)${SNIPPET_CLOSE}`, 'g'),
    (_, word: string) => colors.bold(word),
  );
}

function renderMatch(carnet: Carnet, match: SessionMatch, io: Io, all: boolean): string {
  const colors = paint(io);
  const { session } = match;
  const summary = recap(carnet, session);
  const head = [
    colors.bold(sessionReference(session)),
    colors.dim(
      [session.kind, session.status, day(session.lastActiveAt), all ? session.workspace : '']
        .filter(Boolean)
        .join(' · '),
    ),
  ].join('  ');
  const lines = [head, `  Main: ${summary.main}`];
  if (summary.waitingCount > 0) {
    const more = summary.waitingCount - summary.waiting.length;
    lines.push(`  Waiting on you: ${summary.waiting.join(' · ')}${more > 0 ? ` (+${more})` : ''}`);
  }
  if (summary.events.length > 0) lines.push(`  Last: ${summary.events.join(' · ')}`);
  for (const hit of match.hits) {
    lines.push(`  ${colors.dim(hitLabel(hit))}  ${highlight(hit.snippet, colors, io)}`);
  }
  if (match.partial) lines.push(colors.dim('  transcript partly indexed (size cap)'));
  lines.push(`  ${colors.cyan(`→ ${resumeHint(carnet, session)}`)}`);
  return lines.join('\n');
}

function jsonResults(carnet: Carnet, results: SearchResults, pending: boolean): unknown {
  const plain = (snippet: string) => flatten(snippet);
  return {
    pending,
    sessions: results.sessions.map((match) => ({
      id: match.session.id,
      name: match.session.name,
      workspace: match.session.workspace,
      kind: match.session.kind,
      status: match.session.status,
      lastActiveAt: match.session.lastActiveAt,
      score: match.score,
      partial: match.partial,
      recap: recap(carnet, match.session),
      hits: match.hits.map((hit) => ({ ...hit, snippet: plain(hit.snippet) })),
      resume: resumeHint(carnet, match.session),
    })),
    notes: results.notes.map((note) => ({ ...note, snippet: plain(note.snippet) })),
  };
}

export function findOnce(carnet: Carnet, io: Io, options: FindOptions): void {
  const all = options.all ?? false;
  let pending = false;
  if (options.reindex) {
    const { sessions } = carnet.search.reindex(all);
    if (!options.json) io.stdout(`reindexed ${sessions} session${sessions === 1 ? '' : 's'}\n`);
    if (!options.question) return;
  } else {
    pending = carnet.search.refresh(all).pending;
  }
  const question = options.question?.trim();
  if (!question) {
    throw new CliError('Nothing to search', 'rucher find "which session talked about the cache"');
  }
  const results = carnet.search.find(question, { all, limit: options.limit });
  if (options.json) {
    io.stdout(`${JSON.stringify(jsonResults(carnet, results, pending), null, 2)}\n`);
    return;
  }
  const colors = paint(io);
  const blocks = results.sessions.map((match) => renderMatch(carnet, match, io, all));
  if (results.notes.length > 0) {
    blocks.push(
      [
        colors.bold('Notes'),
        ...results.notes.map(
          (note) =>
            `  ${colors.dim(`#${note.number} ${note.kind}${all ? ` · ${note.workspace}` : ''}`)}  ${highlight(note.snippet, colors, io)}`,
        ),
      ].join('\n'),
    );
  }
  if (blocks.length === 0) blocks.push(colors.dim(`no session matches "${question}"`));
  if (pending) {
    blocks.push(colors.dim('the index is still catching up: rucher find --reindex reads it all'));
  }
  io.stdout(`${blocks.join('\n\n')}\n`);
}
