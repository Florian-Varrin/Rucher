import type { ThenPrimitive } from '@rucher/protocol';
import { CarnetError } from '../errors.ts';
import type { Workspace } from '../workspace/locate.ts';
import type { Session } from '../sessions.ts';
import { claudeCode } from './claude-code.ts';
import { rucherServer } from './rucher.ts';
import type { LaunchPlan } from '../launch-plan.ts';
import type { UndoStep } from '../workspace/undo.ts';

export interface HostSessionPayload {
  session_id: string;
  cwd?: string | undefined;
  source?: string | undefined;
  session_title?: string | undefined;
}

export interface HostPromptPayload {
  session_id: string;
  cwd?: string | undefined;
  session_title?: string | undefined;
  transcript_path?: string | undefined;
}

export interface HostSubagentPayload {
  session_id: string;
  agent_id: string;
  agent_type?: string | undefined;
  cwd?: string | undefined;
  description?: string | undefined;
  agent_transcript_path?: string | undefined;
  // The main session's transcript, from which the subagent's own files are found at its start.
  transcript_path?: string | undefined;
}

export interface HostStopPayload {
  session_id: string;
  cwd?: string | undefined;
  failed: boolean;
  transcript_path?: string | undefined;
}

export interface HostSessionEndPayload {
  session_id: string;
  cwd?: string | undefined;
  reason?: string | undefined;
  transcript_path?: string | undefined;
}

// One exchange of a conversation: a prompt and the text answered to it.
export interface TranscriptChunk {
  offset: number;
  at: string | null;
  text: string;
}

export interface TranscriptSlice {
  chunks: TranscriptChunk[];
  nextOffset: number;
  size: number;
}

export interface HostToolPayload {
  session_id: string;
  cwd?: string | undefined;
  tool_name?: string | undefined;
  agent_id?: string | undefined;
  agent_type?: string | undefined;
  transcript_path?: string | undefined;
  path?: string | undefined;
  file_path?: string | undefined;
  command?: string | undefined;
  // An Agent call's subagent type, and the agent names it may launch: description, then prompt.
  subagent_type?: string | undefined;
  launched_names?: string[] | undefined;
}

export interface HostCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface HostRender {
  written: string[];
  removed: string[];
}

export interface RelocatedFolder {
  from: string;
  to: string;
}

export interface ProjectRelocation {
  moves: RelocatedFolder[];
  // In the order applied, so they undo in reverse.
  undo: UndoStep[];
}

export type Orchestration = 'main' | 'server';

export interface HookHost {
  processId(env: NodeJS.ProcessEnv): number | null;
  sessionIdFromEnvironment(env: NodeJS.ProcessEnv): string | undefined;
  projectDirectory(env: NodeJS.ProcessEnv): string | undefined;
  parseSessionPayload(json: string): HostSessionPayload;
  parseStopPayload(json: string): HostStopPayload;
  parsePromptPayload(json: string): HostPromptPayload;
  parseSubagentPayload(json: string): HostSubagentPayload;
  parseSessionEndPayload(json: string): HostSessionEndPayload;
  parseToolPayload(json: string): HostToolPayload;
  subagentNames(payload: HostSubagentPayload): string[];
  subagentInheritsContext(payload: HostSubagentPayload): boolean;
  rendersSystemPrompt(source: string): boolean;
  promptTitle(payload: HostPromptPayload): string | undefined;
}

export interface TranscriptUsage {
  turns: number;
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
  // Tokens the model read on its first and last turn: what the agent started from and ended with.
  firstContext: number;
  lastContext: number;
}

export type LiveSession = { kind: 'background'; id: string } | { kind: 'interactive' };

export interface LaunchHost {
  command(plan: LaunchPlan, passthrough?: readonly string[]): HostCommand;
  // Where the host is still running the session, if anywhere; undefined when it can't tell.
  liveSession?(sessionId: string, env?: NodeJS.ProcessEnv): LiveSession | undefined;
  attachCommand?(id: string): HostCommand;
  renameInstruction(name: string): string;
  transcriptFiles(session: Session, env?: NodeJS.ProcessEnv): string[];
  readTranscript?(path: string, fromOffset: number, maxBytes: number): TranscriptSlice;
  transcriptUsage?(path: string): TranscriptUsage | undefined;
  lastContext?(path: string): number | undefined;
  hasConversation(session: Session, env?: NodeJS.ProcessEnv): boolean;
  // True when the host carried the parent's conversation on under childId, rather than forking it.
  continues(parent: Session, childId: string, env?: NodeJS.ProcessEnv): boolean;
}

export interface Host {
  id: string;
  displayName: string;
  orchestration: Orchestration;
  // The then steps the host can run; the others never show as a next step.
  thenPrimitives: readonly ThenPrimitive[];
  renderRunDirectory(workspace: Workspace): HostRender;
  // The host's own files kept per run directory, moved when a workspace is renamed.
  relocateProject?(
    from: string,
    to: string,
    env: NodeJS.ProcessEnv,
    mode?: 'move' | 'merge',
  ): ProjectRelocation | null;
  moveTrust?(from: string, to: string | null, env: NodeJS.ProcessEnv): boolean;
  hooks?: HookHost;
  launch?: LaunchHost;
}

export const DEFAULT_HOST = 'claude-code';

const HOSTS: Readonly<Record<string, Host>> = {
  [claudeCode.id]: claudeCode,
  [rucherServer.id]: rucherServer,
};

export function allHosts(): Host[] {
  return Object.values(HOSTS);
}

export function hostById(id: string): Host {
  const host = HOSTS[id];
  if (!host) {
    throw new CarnetError(
      'UNKNOWN_HOST',
      `Unknown host "${id}" (available: ${Object.keys(HOSTS).join(', ')})`,
    );
  }
  return host;
}

export function hookHost(id: string): HookHost {
  const host = hostById(id);
  if (!host.hooks) {
    throw new CarnetError('HOST_WITHOUT_HOOKS', `${host.displayName} sessions run no hooks`);
  }
  return host.hooks;
}

export function launchHost(id: string): LaunchHost {
  const host = hostById(id);
  if (!host.launch) {
    throw new CarnetError(
      'HOST_CANNOT_LAUNCH',
      `${host.displayName} sessions are not launched from the command line`,
    );
  }
  return host.launch;
}
