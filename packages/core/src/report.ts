import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const HEADING = /^##\s+(.+?)\s*$/;
const FENCE = /^\s*(```|~~~)/;

function normalize(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function hasSection(markdown: string, names: readonly string[]): boolean {
  return extractSection(markdown, names) !== undefined;
}

// A `## ` line inside a code fence is an example, not a section of the report.
function headings(lines: readonly string[]): (string | undefined)[] {
  let fenced = false;
  return lines.map((line) => {
    if (FENCE.test(line)) fenced = !fenced;
    return fenced ? undefined : HEADING.exec(line)?.[1];
  });
}

function headingTitle(heading: string): string {
  const [title = ''] = normalize(heading)
    .replace(/^\d+[.)]\s*/, '')
    .replace(/[*_`]/g, '')
    .split(/[:(]/);
  return title.trim();
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchRank(heading: string, names: readonly string[]): number {
  const title = headingTitle(heading);
  if (names.some((name) => title === name || title === `${name}s`)) return 1;
  const word = names.some((name) =>
    new RegExp(`(^|[^a-z0-9])${escape(name)}s?($|[^a-z0-9])`).test(title),
  );
  return word ? 2 : 0;
}

export function extractSection(markdown: string, names: readonly string[]): string | undefined {
  const wanted = names.map(normalize);
  const lines = markdown.split('\n');
  const titles = headings(lines);
  const ranks = titles.map((heading) => (heading === undefined ? 0 : matchRank(heading, wanted)));
  // An exact heading wins over one that only contains the name: `## Done` over `## Verification done`.
  const exact = ranks.indexOf(1);
  const start = exact !== -1 ? exact : ranks.indexOf(2);
  if (start === -1) return undefined;
  const end = titles.findIndex((heading, index) => index > start && heading !== undefined);
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join('\n')
    .trim();
}

export function readReport(path: string | null): string | undefined {
  return path && existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

export function appendToReport(path: string | null, markdown: string): void {
  const current = readReport(path);
  if (current === undefined || !path) return;
  const separator = current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  appendFileSync(path, `${separator}${markdown.trimEnd()}\n`);
}

// A promoted agent's next report replaces this one, and a review still needs the plan.
export function keptReportPath(report: string, kind: string): string {
  return report.replace(/(\.md)?$/, `.${kind}.md`);
}

/** The reports a promoted agent kept beside its own, by the kind it had then. */
export function keptReports(report: string): { kind: string; path: string }[] {
  const stem = basename(report).replace(/\.md$/, '');
  const folder = dirname(report);
  let files: string[];
  try {
    files = readdirSync(folder);
  } catch {
    return [];
  }
  return files.flatMap((file) => {
    const kind = file.startsWith(`${stem}.`)
      ? /^([a-z0-9][a-z0-9-]*)\.md$/.exec(file.slice(stem.length + 1))?.[1]
      : undefined;
    return kind ? [{ kind, path: join(folder, file) }] : [];
  });
}

// A plan's steps: its ### headings, else its numbered lines.
export function planSteps(plan: string | undefined): string[] {
  if (!plan) return [];
  const headings = plan.split('\n').filter((line) => /^###\s/.test(line));
  const steps =
    headings.length > 0 ? headings : plan.split('\n').filter((line) => /^\d+\.\s/.test(line));
  return steps.map((line) => line.replace(/^###\s+/, '').trim());
}

export function firstLines(text: string | undefined, max: number): string[] {
  if (!text) return [];
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  return lines.length > max ? [...lines.slice(0, max), '…'] : lines;
}

const FILE_PATH = /`((?:[\w.@-]+\/)*[\w.@-]+\.(?:ts|tsx|js|mjs|json|md|yml|yaml|sh|sql))`/g;

// The main validates and applies from steps and files; the full plan stays with the agent that
// wrote it, or reaches a cold implementer through its brief.
export function planOutline(plan: string): string {
  const steps = planSteps(plan);
  const files = [...new Set([...plan.matchAll(FILE_PATH)].map((match) => match[1]))];
  const lines = steps.length > 0 ? steps : firstLines(plan, 15);
  if (files.length > 0) lines.push(`Files: ${files.join(', ')}`);
  return lines.join('\n');
}

const PULL_REQUEST_SECTIONS = [
  ['Done', 'done'],
  ['To test', 'to test'],
  ['Risks', 'risks'],
] as const;

/** A PR's title and body from an implement report: its commit message, then what it did. */
export function pullRequestText(markdown: string): { title: string | undefined; body: string } {
  const message = extractSection(markdown, ['commit message']);
  const title = message
    ?.split('\n')
    .map((line) => line.trim().replace(/^`+|`+$/g, ''))
    .find(Boolean);
  const body = PULL_REQUEST_SECTIONS.flatMap(([heading, name]) => {
    const text = extractSection(markdown, [name]);
    return text ? [`## ${heading}\n\n${text}`] : [];
  }).join('\n\n');
  return { title, body };
}
