import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const HEADING = /^##\s+(.+?)\s*$/;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

export function hasSection(markdown: string, names: readonly string[]): boolean {
  return extractSection(markdown, names) !== undefined;
}

export function extractSection(markdown: string, names: readonly string[]): string | undefined {
  const wanted = names.map(normalize);
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => {
    const heading = HEADING.exec(line)?.[1];
    return heading !== undefined && wanted.some((name) => normalize(heading).includes(name));
  });
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => HEADING.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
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
export function keptReportPath(report: string, kind: 'research' | 'analyze'): string {
  return report.replace(/(\.md)?$/, kind === 'analyze' ? '.plan.md' : '.research.md');
}
