import type { CommandNames } from '@rucher/core';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Those a session without a terminal offers, written by hand for Claude Code 2.1.345: a missing
// name costs less than a preset refused for nothing.
const SHIPPED = [
  'batch claude-api code-review compact context cost debug effort init loop review run schedule',
  'security-review simplify usage verify',
].flatMap((line) => line.split(' '));

function entries(directory: string) {
  try {
    return existsSync(directory) ? readdirSync(directory, { withFileTypes: true }) : [];
  } catch {
    return [];
  }
}

// Undefined when there is no skill file to type.
function typedSkill(path: string): string | undefined {
  try {
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(path, 'utf8'))?.[1];
    return /^user-invocable:[ \t]*false\b/m.test(frontmatter ?? '') ? undefined : path;
  } catch {
    return undefined;
  }
}

/** Claude Code's own commands, and those of the user's and the directories' files. */
export function claudeCommandNames(
  env: NodeJS.ProcessEnv,
  directories: readonly string[],
): CommandNames {
  const files = new Map<string, string>();
  const roots = [
    env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    ...directories.map((directory) => join(directory, '.claude')),
  ];
  for (const root of roots) {
    for (const file of entries(join(root, 'commands'))) {
      if (!file.name.endsWith('.md')) continue;
      const path = join(root, 'commands', file.name);
      files.set(file.name.slice(0, -'.md'.length), `the command ${path}`);
    }
    for (const folder of entries(join(root, 'skills'))) {
      const skill = typedSkill(join(root, 'skills', folder.name, 'SKILL.md'));
      if (skill) files.set(folder.name, `the skill ${skill}`);
    }
  }
  return { shipped: new Map(SHIPPED.map((name) => [name, 'a Claude Code command'])), files };
}
