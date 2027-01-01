import {
  existsSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  AGENTS_FILE,
  type Workspace,
  INSTRUCTIONS_FILE,
  definitionInstructions,
} from '@rucher/core';
import { PROMPT_FILE } from '@rucher/core';
import { harnessNotesFile, resolvedConfig } from '@rucher/core';
import { claudeCodeDialect } from './claude-code-dialect.ts';
import {
  GENERATED_MARKER,
  markdownCopy,
  mergeSettings,
  removeStaleCopies,
  writeGenerated,
} from '@rucher/core';
import { RucherError, THEN_PRIMITIVES } from '@rucher/protocol';
import type { Interface, RunDirectoryRender, ProjectRelocation } from '@rucher/core';
import { shellQuote, type UndoStep } from '@rucher/core';
import { claudeConfigFile, claudeProjectFolder } from './claude-code-store.ts';
import { claudeCommandNames } from './claude-code-commands.ts';
import { claudeCodeHooks } from './claude-code-hooks.ts';
import { claudeCodeLaunch } from './claude-code-launch.ts';

export { claudeConfigFile, claudeProjectFolder, transcriptTitle } from './claude-code-store.ts';

const SETTINGS_FILE = join('.claude', 'settings.json');
const HARNESS_NOTES = harnessNotesFile(claudeCodeDialect.id);

// Instruction files are copied, not linked: an @ import inside a link resolves next to its target,
// outside the run directory, where Claude Code skips it without approval.
export function instructionFiles(workspace: Workspace): string[] {
  if (!existsSync(workspace.definition)) return [];
  return readdirSync(workspace.definition, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.endsWith('.md') && item.name !== PROMPT_FILE)
    .map((item) => item.name)
    .sort();
}

// Claude Code has no reliable native AGENTS.md loading, so a generated CLAUDE.md imports it.
function runDirectoryCopies(workspace: Workspace): Map<string, string> {
  const agents = definitionInstructions(workspace) === AGENTS_FILE;
  const read = (name: string) => readFileSync(join(workspace.definition, name), 'utf8');
  const copies = new Map(
    instructionFiles(workspace).map((name) => [name, markdownCopy(read(name))]),
  );
  if (!agents) return copies;
  const imports = copies.has(AGENTS_FILE) ? [`@${AGENTS_FILE}`] : [];
  if (existsSync(join(workspace.definition, HARNESS_NOTES))) {
    copies.set(HARNESS_NOTES, markdownCopy(read(HARNESS_NOTES)));
    imports.push(`@${HARNESS_NOTES}`);
  }
  if (imports.length) copies.set(INSTRUCTIONS_FILE, markdownCopy(`${imports.join('\n')}\n`));
  return copies;
}

function harnessMemoryOn(workspace: Workspace, env?: NodeJS.ProcessEnv): boolean {
  if (!env) return false;
  return (
    resolvedConfig(env, workspace, { strict: false }).values.get('context.harnessMemory') === true
  );
}

export function workspaceSettings(
  workspace: Workspace,
  env?: NodeJS.ProcessEnv,
): Record<string, unknown> {
  return mergeSettings(
    {
      '//': GENERATED_MARKER,
      permissions: {
        additionalDirectories: workspace.repos.map((repo) => repo.path),
        // The guard narrows this to each agent's own file.
        allow: ['Edit(/notes/**)'],
        // The copies are rewritten on every render: instructions are edited in the definition.
        deny: [...runDirectoryCopies(workspace).keys()].sort().map((name) => `Edit(/${name})`),
      },
      // The launcher injects the plugin: a marketplace install would load its hooks a second time.
      enabledPlugins: { 'rucher@rucher': false, 'rucher-beta@rucher': false },
      ...(harnessMemoryOn(workspace, env) ? {} : { autoMemoryEnabled: false }),
    },
    workspace.harnesses['claude-code']?.settings ?? {},
  );
}

function removeStaleHarnessNotes(workspace: Workspace, keep: ReadonlySet<string>): string[] {
  const directory = join(workspace.runDirectory, dirname(HARNESS_NOTES));
  const removed = removeStaleCopies(
    directory,
    new Set(
      [...keep]
        .filter((name) => dirname(name) === dirname(HARNESS_NOTES))
        .map((name) => basename(name)),
    ),
  );
  if (existsSync(directory) && readdirSync(directory).length === 0) rmdirSync(directory);
  return removed.map((name) => join(dirname(HARNESS_NOTES), name));
}

function renderClaudeRunDirectory(
  workspace: Workspace,
  env?: NodeJS.ProcessEnv,
): RunDirectoryRender {
  const rendered: RunDirectoryRender = { written: [], removed: [] };
  const copies = runDirectoryCopies(workspace);
  for (const [name, content] of [...copies].sort(([a], [b]) => a.localeCompare(b))) {
    if (writeGenerated(join(workspace.runDirectory, name), content)) rendered.written.push(name);
  }
  const names = new Set(copies.keys());
  rendered.removed.push(...removeStaleCopies(workspace.runDirectory, names));
  rendered.removed.push(...removeStaleHarnessNotes(workspace, names));
  const settings = `${JSON.stringify(workspaceSettings(workspace, env), null, 2)}\n`;
  if (writeGenerated(join(workspace.runDirectory, SETTINGS_FILE), settings)) {
    rendered.written.push(SETTINGS_FILE);
  }
  return rendered;
}

function renameStep(from: string, to: string): UndoStep {
  return {
    command: `mv ${shellQuote(to)} ${shellQuote(from)}`,
    run: () => renameSync(to, from),
  };
}

function moveProject(source: string, target: string): ProjectRelocation {
  if (existsSync(target)) {
    throw new RucherError(
      'WORKSPACE_EXISTS',
      `Claude Code already has a project folder: ${target}`,
    );
  }
  renameSync(source, target);
  return { moves: [{ from: source, to: target }], undo: [renameStep(source, target)] };
}

const MEMORY_INDEX = 'MEMORY.md';

// Conversations are named by uuid and never collide; memory files can, so they take a prefix.
function mergeProject(source: string, target: string, prefix: string): ProjectRelocation {
  const relocation: ProjectRelocation = { moves: [], undo: [] };
  const move = (from: string, to: string) => {
    if (existsSync(to)) {
      throw new RucherError('WORKSPACE_EXISTS', `Claude Code project file already exists: ${to}`);
    }
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
    relocation.moves.push({ from, to });
    relocation.undo.push(renameStep(from, to));
  };
  for (const entry of readdirSync(source)) {
    if (entry !== 'memory') move(join(source, entry), join(target, entry));
  }
  const memory = join(source, 'memory');
  if (!existsSync(memory)) return removeEmpty(relocation, [source]);
  const renamed = new Map<string, string>();
  for (const entry of readdirSync(memory)) {
    if (entry === MEMORY_INDEX) continue;
    const name = existsSync(join(target, 'memory', entry)) ? `${prefix}-${entry}` : entry;
    if (name !== entry) renamed.set(entry, name);
    move(join(memory, entry), join(target, 'memory', name));
  }
  const fromIndex = join(memory, MEMORY_INDEX);
  if (existsSync(fromIndex)) {
    const intoIndex = join(target, 'memory', MEMORY_INDEX);
    if (!existsSync(intoIndex)) move(fromIndex, intoIndex);
    else {
      const original = readFileSync(intoIndex, 'utf8');
      const added = [...renamed].reduce(
        (text, [from, to]) => text.replaceAll(`(${from})`, `(${to})`),
        readFileSync(fromIndex, 'utf8'),
      );
      const separator = original.endsWith('\n') || original === '' ? '' : '\n';
      writeFileSync(intoIndex, `${original}${separator}\n## Ex-workspace ${prefix}\n\n${added}`);
      const fromText = readFileSync(fromIndex, 'utf8');
      unlinkSync(fromIndex);
      relocation.undo.push({
        command: `# restore ${shellQuote(intoIndex)} and ${shellQuote(fromIndex)} by hand`,
        run: () => {
          writeFileSync(fromIndex, fromText);
          writeFileSync(intoIndex, original);
        },
      });
    }
  }
  return removeEmpty(relocation, [memory, source]);
}

// The emptied folders go too; the undo recreates them before moving the files back.
function removeEmpty(relocation: ProjectRelocation, folders: string[]): ProjectRelocation {
  for (const folder of folders) {
    if (readdirSync(folder).length > 0) continue;
    rmdirSync(folder);
    relocation.undo.push({
      command: `mkdir -p ${shellQuote(folder)}`,
      run: () => mkdirSync(folder, { recursive: true }),
    });
  }
  return relocation;
}

function relocateProject(
  from: string,
  to: string,
  env: NodeJS.ProcessEnv,
  mode: 'move' | 'merge' = 'move',
): ProjectRelocation | null {
  const source = claudeProjectFolder(from, env);
  const target = claudeProjectFolder(to, env);
  if (!existsSync(source)) return null;
  if (mode === 'move') return moveProject(source, target);
  if (!existsSync(target)) return moveProject(source, target);
  return mergeProject(source, target, basename(from));
}

// Every running Claude session rewrites this file, so it is re-read right before the write and
// only the trust entry changes. Without a target, the entry is dropped.
function moveTrust(from: string, to: string | null, env: NodeJS.ProcessEnv): boolean {
  const file = claudeConfigFile(env);
  if (!existsSync(file)) return false;
  const config = JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, unknown> };
  const projects = config.projects;
  if (!projects || !(from in projects) || (to !== null && to in projects)) return false;
  config.projects = Object.fromEntries(
    Object.entries(projects).flatMap(([key, value]) =>
      key !== from ? [[key, value]] : to === null ? [] : [[to, value]],
    ),
  );
  const temporary = `${file}.rucher-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: statSync(file).mode });
  renameSync(temporary, file);
  return true;
}

export const claudeCode: Interface = {
  id: 'claude-code',
  displayName: claudeCodeDialect.displayName,
  mode: 'interactive',
  harness: claudeCodeDialect.id,
  dialect: claudeCodeDialect,
  // Waves need the server's scheduler.
  thenPrimitives: THEN_PRIMITIVES.filter((primitive) => primitive !== 'waves'),
  renderRunDirectory: renderClaudeRunDirectory,
  commandNames: claudeCommandNames,
  relocateProject,
  moveTrust,
  hooks: claudeCodeHooks,
  launch: claudeCodeLaunch,
};
