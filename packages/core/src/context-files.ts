import { exists, readdirEntries, readFile, rucherPaths, stat } from '@rucher/system';
import { join } from 'node:path';
import {
  definitionInstructions,
  repoInstructionsPath,
  type Workspace,
} from './workspace/workspace.ts';

export function harnessNotesFile(harness: string): string {
  return join('harnesses', `${harness}.md`);
}

export function repoInstructionNames(): string[] {
  return ['AGENTS.md', 'CLAUDE.md'];
}

export interface ContextText {
  file: string;
  text: string;
}

export interface RepoOwnFile {
  file: string;
  path: string;
  // native: the harness also loads the file itself. listed: the agent is given the path.
  loading: 'native' | 'listed';
}

export interface RepoContext {
  name: string;
  path: string;
  personal?: ContextText;
  own: RepoOwnFile[];
}

export interface WorkspaceContext {
  name: string;
  workspace?: ContextText;
  harnessNotes?: ContextText;
  repos: RepoContext[];
}

export interface ContextOptions {
  // Instruction files the harness loads itself from each repo; empty when it loads none.
  nativeFiles: readonly string[];
  harness?: string | undefined;
  // False when the workspace instructions reach the agent another way, as files.
  workspaceText?: boolean | undefined;
}

export interface ContextAppendOptions {
  workspace: boolean;
  repoFiles: boolean;
}

function readText(path: string): string | undefined {
  if (!exists(path)) return undefined;
  return readFile(path).trim() || undefined;
}

// One level of @ imports of definition files, for a harness that gets the text without the files.
function inlineImports(text: string, definition: string): string {
  return text
    .split('\n')
    .map((line) => {
      const target = /^@([\w./-]+\.md)\s*$/.exec(line)?.[1];
      if (!target || target.startsWith('/') || target.includes('..')) return line;
      return readText(join(definition, target)) ?? line;
    })
    .join('\n');
}

export function repoInstructionFile(repoPath: string): string | undefined {
  if (exists(join(repoPath, 'AGENTS.md'))) return 'AGENTS.md';
  if (exists(join(repoPath, 'CLAUDE.md'))) return 'CLAUDE.md';
  return undefined;
}

function repoOwnFiles(repoPath: string, nativeFiles: readonly string[]): RepoOwnFile[] {
  const file = repoInstructionFile(repoPath);
  if (!file) return [];
  return [
    {
      file,
      path: join(repoPath, file),
      loading: nativeFiles.includes(file) ? 'native' : 'listed',
    },
  ];
}

export function workspaceContext(workspace: Workspace, options: ContextOptions): WorkspaceContext {
  const instructionsFile = options.workspaceText === false ? '' : definitionInstructions(workspace);
  const instructions = instructionsFile
    ? readText(join(workspace.definition, instructionsFile))
    : undefined;
  const notesFile = options.harness && harnessNotesFile(options.harness);
  const notes = notesFile ? readText(join(workspace.definition, notesFile)) : undefined;
  return {
    name: workspace.name,
    ...(instructions
      ? {
          workspace: {
            file: instructionsFile,
            text: inlineImports(instructions, workspace.definition),
          },
        }
      : {}),
    ...(notesFile && notes ? { harnessNotes: { file: notesFile, text: notes } } : {}),
    repos: workspace.repos.map((repo) => {
      const personal = readText(repoInstructionsPath(workspace, repo.name));
      return {
        name: repo.name,
        path: repo.path,
        ...(personal
          ? { personal: { file: join('repos', `${repo.name}.md`), text: personal } }
          : {}),
        own: repoOwnFiles(repo.path, options.nativeFiles),
      };
    }),
  };
}

// Links followed: a linked rule is a file, a folder named x.md is not.
export function globalRuleNames(directory: string): string[] {
  if (!exists(directory)) return [];
  return readdirEntries(directory)
    .filter((item) => item.name.endsWith('.md') && stat(join(directory, item.name))?.isFile())
    .map((item) => item.name)
    .sort();
}

export function globalRulesText(env: NodeJS.ProcessEnv): string {
  const directory = join(rucherPaths(env).config, 'rules');
  const texts = globalRuleNames(directory)
    .map((name) => readText(join(directory, name)))
    .filter((text): text is string => Boolean(text));
  return texts.length ? `Rules for every agent:\n\n${texts.join('\n\n')}` : '';
}

// Most general first: a later section refines an earlier one.
export function contextAppend(context: WorkspaceContext, options: ContextAppendOptions): string {
  const sections: string[] = [];
  if (options.workspace && (context.workspace || context.harnessNotes)) {
    const texts = [context.workspace?.text, context.harnessNotes?.text].filter(Boolean);
    sections.push(`Instructions of the ${context.name} workspace:\n\n${texts.join('\n\n')}`);
  }
  const personal = context.repos.filter((repo) => repo.personal);
  if (personal.length) {
    sections.push(
      [
        "The human's own instructions per repo, adding to each repo's instruction files:",
        ...personal.map((repo) => `## Repo ${repo.name} (${repo.path})\n\n${repo.personal?.text}`),
      ].join('\n\n'),
    );
  }
  const listed = context.repos.flatMap((repo) =>
    repo.own.map((own) => `- ${repo.name}: ${own.path}`),
  );
  if (options.repoFiles && listed.length) {
    sections.push(
      `Instruction files of the repos: read a repo's before working in it.\n${listed.join('\n')}`,
    );
  }
  return sections.join('\n\n');
}
