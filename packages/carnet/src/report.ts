import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const HEADING = /^##\s+(.+?)\s*$/;
const FENCE = /^\s*(```|~~~)/;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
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

export function extractSection(markdown: string, names: readonly string[]): string | undefined {
  const wanted = names.map(normalize);
  const lines = markdown.split('\n');
  const titles = headings(lines);
  const start = titles.findIndex(
    (heading) => heading !== undefined && wanted.some((name) => normalize(heading).includes(name)),
  );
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
export function keptReportPath(report: string, kind: 'research' | 'plan'): string {
  return report.replace(/(\.md)?$/, kind === 'plan' ? '.plan.md' : '.research.md');
}
