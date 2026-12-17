import type { Ctx } from '@rucher/carnet';
import type { Workspace } from './workspace/locate.ts';
import {
  compareNotes,
  DEFAULT_HALF_LIFE_DAYS,
  listNotes,
  NOTE_KINDS,
  type NoteKind,
  type WeightedNote,
} from '@rucher/carnet';

export const MEMORY_MAX_CHARACTERS = 1000;

const KIND_TITLES: Readonly<Record<NoteKind, string>> = {
  dead_end: 'Dead ends',
  decision: 'Decisions',
  learning: 'Learnings',
};

// Cut first what loses least: learnings, then decisions; dead ends go last.
const CUT_ORDER: readonly NoteKind[] = ['learning', 'decision', 'dead_end'];

export function memoryMaxCharacters(value: string | undefined): number {
  const characters = Number(value);
  return Number.isInteger(characters) && characters > 0 ? characters : MEMORY_MAX_CHARACTERS;
}

export interface MemoryOptions {
  maxCharacters?: number | undefined;
  halfLifeDays?: number | undefined;
}

interface MemoryScope {
  title: string;
  notes: WeightedNote[];
}

function noteLine(note: WeightedNote): string {
  const repos = note.repos.length ? `[${note.repos.join(', ')}] ` : '';
  return `  #${String(note.id).padEnd(4)}${repos}${note.text}`;
}

function render(scope: MemoryScope, kept: WeightedNote[]): string {
  const total = scope.notes.length;
  const leftOut = total - kept.length;
  const count = `${total} note${total > 1 ? 's' : ''}`;
  const pointer = leftOut ? `${leftOut} left out, note_list for the rest` : 'note_list for details';
  const lines = [`${scope.title} (${count}, ${pointer}):`];
  for (const kind of NOTE_KINDS) {
    const ofKind = kept.filter((note) => note.kind === kind);
    if (!ofKind.length) continue;
    lines.push('', KIND_TITLES[kind], ...ofKind.map(noteLine));
  }
  return lines.join('\n');
}

export function renderMemory(scope: MemoryScope, maxCharacters = MEMORY_MAX_CHARACTERS): string {
  const kept = [...scope.notes];
  let text = render(scope, kept);
  while (text.length > maxCharacters && kept.length) {
    const kind = CUT_ORDER.find((candidate) => kept.some((note) => note.kind === candidate));
    const lowest = kept.findLastIndex((note) => note.kind === kind);
    kept.splice(lowest, 1);
    text = render(scope, kept);
  }
  return text.length > maxCharacters ? `${text.slice(0, maxCharacters - 1)}…` : text;
}

export function startNotes(
  ctx: Ctx,
  repo: string | null,
  halfLifeDays = DEFAULT_HALF_LIFE_DAYS,
): WeightedNote[] {
  const byId = new Map<number, WeightedNote>();
  const add = (notes: WeightedNote[]) => notes.forEach((note) => byId.set(note.id, note));
  add(listNotes(ctx, { general: true, halfLifeDays }));
  if (repo) add(listNotes(ctx, { repo, halfLifeDays }));
  return [...byId.values()].sort(compareNotes);
}

// Repo notes stay out of context until asked for; this line says they exist.
export function repoNotesIndex(ctx: Ctx, shown: WeightedNote[]): string | undefined {
  const shownIds = new Set(shown.map((note) => note.id));
  const counts = new Map<string, number>();
  for (const note of listNotes(ctx)) {
    if (shownIds.has(note.id)) continue;
    for (const repo of note.repos) counts.set(repo, (counts.get(repo) ?? 0) + 1);
  }
  if (!counts.size) return undefined;
  const repos = [...counts].sort(([first], [second]) => first.localeCompare(second));
  return `Repo notes on demand (note_list repo): ${repos.map(([repo, count]) => `${repo} ${count}`).join(', ')}`;
}

export function memoryPart(
  ctx: Ctx,
  title: string,
  notes: WeightedNote[],
  maxCharacters = MEMORY_MAX_CHARACTERS,
): string | undefined {
  const index = repoNotesIndex(ctx, notes);
  if (!notes.length) return index;
  const budget = index ? maxCharacters - index.length - 2 : maxCharacters;
  const text = renderMemory({ title, notes }, Math.max(budget, 1));
  return index ? `${text}\n\n${index}` : text;
}

function workspaceTitle(workspace: Workspace | null): string {
  return workspace ? `Rucher memory of the ${workspace.name} workspace` : 'Rucher memory';
}

export function sessionStartMemory(
  ctx: Ctx,
  workspace: Workspace | null,
  session: { repo: string | null },
  options: MemoryOptions = {},
): string | undefined {
  const notes = startNotes(ctx, session.repo, options.halfLifeDays);
  return memoryPart(ctx, workspaceTitle(workspace), notes, options.maxCharacters);
}
