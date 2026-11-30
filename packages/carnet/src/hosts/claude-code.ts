import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  readSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  AGENTS_FILE,
  type Workspace,
  INSTRUCTIONS_FILE,
  definitionInstructions,
} from '../workspace/workspace.ts';
import { PROMPT_FILE } from '../prompt/prompt.ts';
import {
  GENERATED_MARKER,
  markdownCopy,
  mergeSettings,
  removeStaleCopies,
  writeGenerated,
} from '../run-directory-files.ts';
import type {
  Host,
  HostRender,
  HostPromptPayload,
  HostSessionEndPayload,
  HostStopPayload,
  HostToolPayload,
  HostSessionPayload,
  HostSubagentPayload,
  LaunchOptions,
  ProjectRelocation,
} from './host.ts';
import { CarnetError } from '../errors.ts';
import { shellQuote, type UndoStep } from '../workspace/undo.ts';

const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const TRANSCRIPT_HEAD_BYTES = 64 * 1024;
const TITLE_PATTERN = /"type":"custom-title","customTitle":("(?:[^"\\]|\\.)*")/g;
const FORK_NAME_PATTERN = /You are (?:agent|fork) `([^`]+)`/;

function payloadObject(json: string): Record<string, unknown> {
  const data = JSON.parse(json) as Record<string, unknown>;
  if (typeof data.session_id !== 'string' || !data.session_id) {
    throw new TypeError('Hook payload has no session_id');
  }
  return data;
}

function text(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' ? value : undefined;
}

// Bash commands are not parsed: their cwd is the only reliable path.
function touchedPath(
  toolName: string | undefined,
  input: unknown,
  cwd: string | undefined,
): string | undefined {
  const fields =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  if (toolName === 'Read' || toolName === 'Edit' || toolName === 'Write') {
    return text(fields, 'file_path');
  }
  if (toolName === 'Grep' || toolName === 'Glob') return text(fields, 'path') ?? cwd;
  if (toolName === 'Bash') return cwd;
  return undefined;
}

function ownTaskDescription(data: Record<string, unknown>, agentId: string): string | undefined {
  const tasks = data.background_tasks;
  if (!Array.isArray(tasks)) return undefined;
  const own = tasks.find(
    (task): task is Record<string, unknown> =>
      typeof task === 'object' && task !== null && (task as Record<string, unknown>).id === agentId,
  );
  return own ? text(own, 'description') : undefined;
}

function subagentMetadataDescription(transcriptPath: string): string | undefined {
  try {
    const metadata = JSON.parse(
      readFileSync(transcriptPath.replace(/\.jsonl$/, '.meta.json'), 'utf8'),
    ) as Record<string, unknown>;
    return text(metadata, 'description');
  } catch {
    return undefined;
  }
}

function launchedNames(toolInput: Record<string, unknown>): string[] | undefined {
  const prompt = text(toolInput, 'prompt');
  const names = [text(toolInput, 'description'), prompt && FORK_NAME_PATTERN.exec(prompt)?.[1]];
  const found = names.filter((name): name is string => Boolean(name));
  return found.length > 0 ? [...new Set(found)] : undefined;
}

function subagentPromptName(transcriptPath: string): string | undefined {
  try {
    const firstLine = readFileSync(transcriptPath, 'utf8').split('\n', 1)[0] ?? '';
    return FORK_NAME_PATTERN.exec(firstLine)?.[1];
  } catch {
    return undefined;
  }
}

// A slice of the file, so a long transcript is never read whole.
function readSlice(path: string, from: 'start' | 'end', bytes: number): string | undefined {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, 'r');
    const size = fstatSync(descriptor).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, from === 'end' ? size - length : 0);
    return buffer.toString('utf8');
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function transcriptTitle(path: string): string | undefined {
  const tail = readSlice(path, 'end', TRANSCRIPT_TAIL_BYTES);
  if (tail === undefined) return undefined;
  const last = [...tail.matchAll(TITLE_PATTERN)].at(-1)?.[1];
  return last === undefined ? undefined : (JSON.parse(last) as string);
}

function records(text: string | undefined): Record<string, unknown>[] {
  return (text ?? '').split('\n').flatMap((line) => {
    try {
      const value = JSON.parse(line) as unknown;
      return value && typeof value === 'object' ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

// Claude Code hands a conversation over to a new id (Remote Control, its daemon) by forking it:
// the old transcript ends with continued-in, the new one opens with derived-from.
function continuesConversation(
  parentFile: string,
  childFile: string,
  parentId: string,
  childId: string,
): boolean {
  const handedOver = records(readSlice(parentFile, 'end', TRANSCRIPT_TAIL_BYTES)).some(
    (record) => record.type === 'continued-in' && record.continuedInSessionId === childId,
  );
  if (handedOver) return true;
  return records(readSlice(childFile, 'start', TRANSCRIPT_HEAD_BYTES)).some(
    (record) =>
      record.type === 'derived-from' &&
      Array.isArray(record.sessions) &&
      record.sessions.some(
        (source: unknown) =>
          !!source &&
          typeof source === 'object' &&
          (source as Record<string, unknown>).id === parentId &&
          (source as Record<string, unknown>).via === 'resume',
      ),
  );
}

const SETTINGS_FILE = join('.claude', 'settings.json');
const BACKEND_NOTES = 'backends/claude.md';

// Instruction files are copied, not linked: an @ import inside a link resolves next to its target,
// outside the run directory, where Claude Code skips it without approval.
export function instructionFiles(workspace: Workspace): string[] {
  if (!existsSync(workspace.definition)) return [];
  return readdirSync(workspace.definition, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.endsWith('.md') && item.name !== PROMPT_FILE)
    .map((item) => item.name)
    .sort();
}

function repoAgentsImports(workspace: Workspace): string[] {
  return workspace.repos
    .filter(
      (repo) =>
        existsSync(join(repo.path, AGENTS_FILE)) &&
        !existsSync(join(repo.path, INSTRUCTIONS_FILE)) &&
        !existsSync(join(repo.path, '.claude', INSTRUCTIONS_FILE)),
    )
    .map((repo) => `@${join(repo.path, AGENTS_FILE)}`);
}

// Claude Code has no reliable native AGENTS.md loading, so a generated CLAUDE.md imports it.
function runDirectoryCopies(workspace: Workspace): Map<string, string> {
  const agents = definitionInstructions(workspace) === AGENTS_FILE;
  const read = (name: string) => readFileSync(join(workspace.definition, name), 'utf8');
  const copies = new Map(
    instructionFiles(workspace).map((name) => [name, markdownCopy(read(name))]),
  );
  if (!agents) return copies;
  const imports = [`@${AGENTS_FILE}`];
  if (existsSync(join(workspace.definition, BACKEND_NOTES))) {
    copies.set(BACKEND_NOTES, markdownCopy(read(BACKEND_NOTES)));
    imports.push(`@${BACKEND_NOTES}`);
  }
  imports.push(...repoAgentsImports(workspace));
  copies.set(INSTRUCTIONS_FILE, markdownCopy(`${imports.join('\n')}\n`));
  return copies;
}

export function workspaceSettings(workspace: Workspace): Record<string, unknown> {
  return mergeSettings(
    {
      '//': GENERATED_MARKER,
      permissions: {
        additionalDirectories: workspace.repos.map((repo) => repo.path),
        // The copies are rewritten on every render: instructions are edited in the definition.
        deny: [...runDirectoryCopies(workspace).keys()].sort().map((name) => `Edit(/${name})`),
      },
    },
    workspace.backends['claude-code']?.settings ?? {},
  );
}

function removeStaleBackendNotes(workspace: Workspace, keep: ReadonlySet<string>): string[] {
  const directory = join(workspace.runDirectory, dirname(BACKEND_NOTES));
  const removed = removeStaleCopies(
    directory,
    new Set(
      [...keep]
        .filter((name) => dirname(name) === dirname(BACKEND_NOTES))
        .map((name) => basename(name)),
    ),
  );
  if (existsSync(directory) && readdirSync(directory).length === 0) rmdirSync(directory);
  return removed.map((name) => join(dirname(BACKEND_NOTES), name));
}

function renderClaudeRunDirectory(workspace: Workspace): HostRender {
  const rendered: HostRender = { written: [], removed: [] };
  const copies = runDirectoryCopies(workspace);
  for (const [name, content] of [...copies].sort(([a], [b]) => a.localeCompare(b))) {
    if (writeGenerated(join(workspace.runDirectory, name), content)) rendered.written.push(name);
  }
  const names = new Set(copies.keys());
  rendered.removed.push(...removeStaleCopies(workspace.runDirectory, names));
  rendered.removed.push(...removeStaleBackendNotes(workspace, names));
  const settings = `${JSON.stringify(workspaceSettings(workspace), null, 2)}\n`;
  if (writeGenerated(join(workspace.runDirectory, SETTINGS_FILE), settings)) {
    rendered.written.push(SETTINGS_FILE);
  }
  return rendered;
}

function launchArguments(options: LaunchOptions = {}): string[] {
  return [
    ...(options.name ? ['--name', options.name] : []),
    ...(options.appendPromptFile ? ['--append-system-prompt-file', options.appendPromptFile] : []),
    ...(options.directories ?? []).flatMap((directory) => ['--add-dir', directory]),
    ...(options.passthrough ?? []),
  ];
}

const RENDERING_SOURCES = new Set(['startup', 'clear', 'compact', 'fork']);

function projectsDirectory(env: NodeJS.ProcessEnv): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
}

// Folder names are prefixes of each other (shop, shop-web): always compute the exact one.
export function claudeProjectFolder(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(projectsDirectory(env), cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR
    ? join(env.CLAUDE_CONFIG_DIR, '.claude.json')
    : join(env.HOME || homedir(), '.claude.json');
}

function renameStep(from: string, to: string): UndoStep {
  return {
    command: `mv ${shellQuote(to)} ${shellQuote(from)}`,
    run: () => renameSync(to, from),
  };
}

function moveProject(source: string, target: string): ProjectRelocation {
  if (existsSync(target)) {
    throw new CarnetError(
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
      throw new CarnetError('WORKSPACE_EXISTS', `Claude Code project file already exists: ${to}`);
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

export const claudeCode: Host = {
  id: 'claude-code',
  displayName: 'Claude Code',
  processId(env) {
    const processId = Number(env.CLAUDE_PID);
    return Number.isInteger(processId) && processId > 0 ? processId : null;
  },
  sessionIdFromEnvironment(env) {
    return env.CLAUDE_CODE_SESSION_ID || undefined;
  },
  projectDirectory(env) {
    return env.CLAUDE_PROJECT_DIR || undefined;
  },
  parseSessionPayload(json): HostSessionPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      source: text(data, 'source'),
      session_title: text(data, 'session_title'),
    };
  },
  parseStopPayload(json): HostStopPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      failed: data.hook_event_name === 'StopFailure',
    };
  },
  parsePromptPayload(json): HostPromptPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      session_title: text(data, 'session_title'),
      transcript_path: text(data, 'transcript_path'),
    };
  },
  parseSubagentPayload(json): HostSubagentPayload {
    const data = payloadObject(json);
    const agentId = text(data, 'agent_id');
    if (!agentId) throw new TypeError('Hook payload has no agent_id');
    return {
      session_id: data.session_id as string,
      agent_id: agentId,
      agent_type: text(data, 'agent_type'),
      cwd: text(data, 'cwd'),
      description: ownTaskDescription(data, agentId),
      agent_transcript_path: text(data, 'agent_transcript_path'),
    };
  },
  parseSessionEndPayload(json): HostSessionEndPayload {
    const data = payloadObject(json);
    return {
      session_id: data.session_id as string,
      cwd: text(data, 'cwd'),
      reason: text(data, 'reason'),
    };
  },
  parseToolPayload(json): HostToolPayload {
    const data = payloadObject(json);
    const toolName = text(data, 'tool_name');
    const cwd = text(data, 'cwd');
    const toolInput =
      typeof data.tool_input === 'object' && data.tool_input !== null
        ? (data.tool_input as Record<string, unknown>)
        : {};
    return {
      session_id: data.session_id as string,
      cwd,
      tool_name: toolName,
      agent_id: text(data, 'agent_id'),
      agent_type: text(data, 'agent_type'),
      path: touchedPath(toolName, data.tool_input, cwd),
      file_path: text(toolInput, 'file_path') ?? text(toolInput, 'notebook_path'),
      command: text(toolInput, 'command'),
      subagent_type: text(toolInput, 'subagent_type'),
      launched_names: launchedNames(toolInput),
    };
  },
  subagentInheritsContext(payload) {
    return payload.agent_type === 'fork';
  },
  // The system prompt is rendered again on these sources and kept as is on resume.
  rendersSystemPrompt(source) {
    return RENDERING_SOURCES.has(source);
  },
  subagentNames(payload) {
    const transcript = payload.agent_transcript_path;
    const candidates = [
      payload.description,
      transcript && subagentMetadataDescription(transcript),
      transcript && subagentPromptName(transcript),
    ];
    return [...new Set(candidates.filter((name): name is string => Boolean(name)))];
  },
  // `/rename` fires no hook of its own; the next prompt carries the new title.
  promptTitle(payload) {
    return (
      payload.session_title ??
      (payload.transcript_path ? transcriptTitle(payload.transcript_path) : undefined)
    );
  },
  launchCommand(sessionId, options) {
    return { command: 'claude', args: ['--session-id', sessionId, ...launchArguments(options)] };
  },
  resumeCommand(session, options) {
    return {
      command: 'claude',
      args: ['--resume', session.id, ...launchArguments({ name: session.name, ...options })],
    };
  },
  forkCommand(parent, options) {
    return {
      command: 'claude',
      args: ['--resume', parent.id, '--fork-session', ...launchArguments(options)],
    };
  },
  // Claude Code keeps each conversation under a project directory derived from its cwd.
  transcriptFiles(session, env = process.env) {
    if (!session.cwd) return [];
    const project = claudeProjectFolder(session.cwd, env);
    return [join(project, `${session.id}.jsonl`), join(project, session.id)].filter((path) =>
      existsSync(path),
    );
  },
  // Claude Code writes no transcript before the first message. Every project directory is
  // searched, so a conversation filed under another cwd is never shadowed by a fresh one.
  hasConversation(session, env = process.env) {
    const projects = projectsDirectory(env);
    if (!existsSync(projects)) return false;
    return readdirSync(projects).some((project) =>
      existsSync(join(projects, project, `${session.id}.jsonl`)),
    );
  },
  continues(parent, childId, env = process.env) {
    if (!parent.cwd) return false;
    const project = claudeProjectFolder(parent.cwd, env);
    return continuesConversation(
      join(project, `${parent.id}.jsonl`),
      join(project, `${childId}.jsonl`),
      parent.id,
      childId,
    );
  },
  renameInstruction(name) {
    return `Ask the human to run /rename ${name} in Claude Code so the titles match.`;
  },
  renderRunDirectory: renderClaudeRunDirectory,
  relocateProject,
  moveTrust,
};
