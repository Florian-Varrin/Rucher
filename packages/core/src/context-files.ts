import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  definitionInstructions,
  repoInstructionsPath,
  type Workspace,
} from './workspace/workspace.ts';

// Literal names: workspace.ts is still loading when the harnesses it imports load this module.
export const REPO_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', join('.claude', 'CLAUDE.md')];

// What Claude Code loads by itself from an added directory, given CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD.
export const CLAUDE_NATIVE_FILES: readonly string[] = ['CLAUDE.md', join('.claude', 'CLAUDE.md')];

export const CLAUDE_CODE_HARNESS_NOTES = join('harnesses', 'claude-code.md');

export interface ContextText {
  file: string;
  text: string;
}

export interface RepoOwnFile {
  file: string;
  path: string;
  // skipped: a file the harness loads already covers the repo.
  loading: 'native' | 'listed' | 'skipped';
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
  if (!existsSync(path)) return undefined;
  return readFileSync(path, 'utf8').trim() || undefined;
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

function repoOwnFiles(repoPath: string, nativeFiles: readonly string[]): RepoOwnFile[] {
  const present = REPO_INSTRUCTION_FILES.filter((file) => existsSync(join(repoPath, file)));
  const covered = present.some((file) => nativeFiles.includes(file));
  return present.map((file) => ({
    file,
    path: join(repoPath, file),
    loading: nativeFiles.includes(file) ? 'native' : covered ? 'skipped' : 'listed',
  }));
}

export function workspaceContext(workspace: Workspace, options: ContextOptions): WorkspaceContext {
  const instructionsFile = options.workspaceText === false ? '' : definitionInstructions(workspace);
  const instructions = instructionsFile
    ? readText(join(workspace.definition, instructionsFile))
    : undefined;
  const notesFile = options.harness && join('harnesses', `${options.harness}.md`);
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
    repo.own.filter((own) => own.loading === 'listed').map((own) => `- ${repo.name}: ${own.path}`),
  );
  if (options.repoFiles && listed.length) {
    sections.push(
      `Instruction files of the repos, not loaded for you: read a repo's before working in it.\n${listed.join('\n')}`,
    );
  }
  return sections.join('\n\n');
}
