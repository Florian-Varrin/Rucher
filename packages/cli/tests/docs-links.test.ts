import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';

const root = fileURLToPath(new URL('../../../', import.meta.url));

function markdownFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return path.endsWith('.md') ? [path] : [];
  });
}

// GitHub's heading anchors: lower case, punctuation dropped, spaces turned into hyphens.
function anchors(file: string): Set<string> {
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  const headings = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => match[1] ?? '');
  return new Set(
    headings.map((heading) =>
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .replace(/\s/g, '-'),
    ),
  );
}

const files = [
  join(root, 'README.md'),
  join(root, 'CONTRIBUTING.md'),
  join(root, 'plugins/claude-code/README.md'),
  ...markdownFiles(join(root, 'docs')),
];

test('the docs and READMEs link to files and headings that exist', () => {
  const broken: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const link = match[1] ?? '';
      if (/^[a-z]+:/.test(link)) continue;
      const [path = '', anchor] = link.split('#');
      const target = path ? join(dirname(file), path) : file;
      const label = `${relative(root, file)} → ${link}`;
      if (!existsSync(target)) broken.push(label);
      else if (anchor && target.endsWith('.md') && !anchors(target).has(anchor)) broken.push(label);
    }
  }
  expect(broken).toEqual([]);
});
