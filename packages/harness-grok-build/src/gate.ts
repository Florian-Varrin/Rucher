// What is refused whatever the agent's contract says: Grok's own tools and Rucher's start folders.
import { basename, isAbsolute, resolve, sep } from 'node:path';
import { absolute, inside, shellCommands, shellWrites } from '@rucher/core';
import { grokBuildDialect } from './dialect.ts';

// Any other tool is refused: an unknown one may write or run what the guard cannot read.
const KNOWN = new Set([
  'Shell',
  'Read',
  'Write',
  'StrReplace',
  'EditNotebook',
  'Delete',
  'Grep',
  'Glob',
  'List',
  'ReadLints',
  'Fetch',
  'WebFetch',
  'WebSearch',
  'SemanticSearch',
  'Await',
  'TodoWrite',
  'ReadTodos',
  'UpdateTodos',
  'ListMcpResources',
  'FetchMcpResource',
]);

const NO_SUBAGENT = 'Grok’s own sub-agents are off: Rucher runs the agents. Do this yourself.';
const REFUSED: Readonly<Record<string, string>> = {
  Task: NO_SUBAGENT,
  WriteShellStdin:
    'Typing into a running command is off, since Rucher cannot check it: run a new command.',
  AskQuestion: 'Grok’s question tool is off.',
};

const PROTECTED =
  'Rucher’s own folders cannot be read or changed by a command or a tool that writes. Run your commands in your working directory.';
const RELATIVE = 'Give the file as an absolute path.';
const AUTO_REVIEW = 'What auto-review lets run is not yours to change.';

// Read by auto-review from every folder of the agent.
const PERMISSIONS = /(^|[\\/])\.cursor[\\/]permissions\.json$/i;

function segment(pattern: string): RegExp | undefined {
  const source = pattern
    .replace(/[.+^$()|\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
    .replace(/\[!/g, '[^')
    .replace(/\{([^{}]*)\}/g, (_, choices: string) => `(?:${choices.replaceAll(',', '|')})`);
  try {
    return new RegExp(`^${source}$`, 'i');
  } catch {
    return undefined;
  }
}

// Whether the shell could expand this pattern to the start folders or into them.
function globReaches(path: string, folders: string): boolean {
  if (!/[*?[{]/.test(path)) return false;
  const given = path.split(sep);
  const target = folders.split(sep);
  return target.every((name, index) => {
    const pattern = given[index];
    if (pattern === undefined) return false;
    if (name.startsWith('.') && !/^[.{]/.test(pattern)) return false;
    return pattern === name || (segment(pattern)?.test(name) ?? false);
  });
}

// Every word is taken for a path, both as written and as the shell reads it.
function paths(command: string, cwd: string): string[] {
  const words = [
    ...command
      .replace(/['"\\]/g, '')
      .split(/[\s;&|<>()=`]+/)
      .map((text) => ({ text, from: cwd })),
    ...shellCommands(command, cwd).flatMap((one) =>
      one.words.flatMap((word) =>
        word.text.split('=').map((text) => ({ text, from: one.cwd ?? cwd })),
      ),
    ),
  ];
  return words.filter(({ text }) => text).map(({ text, from }) => absolute(text, from));
}

function touches(command: string, cwd: string, folders: string): boolean {
  if (inside(cwd, folders)) return true;
  const name = basename(folders);
  if (command.replace(/['"\\]/g, '').includes(name === '.grok-build' ? name : folders)) return true;
  if (shellWrites(command, cwd).some((write) => write.path && inside(write.path, folders))) {
    return true;
  }
  return paths(command, cwd).some((path) => inside(path, folders) || globReaches(path, folders));
}

function loosens(command: string, cwd: string): boolean {
  const written = shellWrites(command, cwd).flatMap((write) => write.path ?? []);
  return [...written, ...paths(command, cwd)].some((path) => PERMISSIONS.test(path));
}

export function subagentRefusal(): string {
  return NO_SUBAGENT;
}

// `cwd` is where the call runs, `folders` holds every start folder.
export function refusal(
  tool: string,
  input: unknown,
  cwd: string,
  folders: string,
): string | undefined {
  if (tool.startsWith('mcp__')) return undefined;
  if (Object.hasOwn(REFUSED, tool)) return REFUSED[tool];
  if (!KNOWN.has(tool)) return `Rucher does not know the tool ${tool}, so it is refused.`;
  const call = grokBuildDialect.toolCall(tool, input, cwd);
  if (call.action === 'write-file') {
    if (!call.filePath) return `Rucher cannot tell which file ${tool} writes, so it is refused.`;
    // Grok would take it from the folder the agent starts in.
    if (!isAbsolute(call.filePath) && !call.filePath.startsWith('~/')) return RELATIVE;
    const path = resolve(absolute(call.filePath, cwd));
    if (inside(path, folders)) return PROTECTED;
    return PERMISSIONS.test(path) ? AUTO_REVIEW : undefined;
  }
  if (call.action === 'shell') {
    if (!call.command) return 'Rucher cannot read this command, so it is refused.';
    const from = call.cwd ?? cwd;
    if (touches(call.command, from, folders)) return PROTECTED;
    return loosens(call.command, from) ? AUTO_REVIEW : undefined;
  }
  return undefined;
}
