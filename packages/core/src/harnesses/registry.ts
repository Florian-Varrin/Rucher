import { RucherError } from '@rucher/protocol';
import type { CompactionRecord, TranscriptUsage } from '@rucher/carnet';
import type { HarnessDialect, Mode, ThenPrimitive, ToolCall } from '@rucher/protocol';
import { registerHarness } from '@rucher/render';
import type { Workspace } from '../workspace/locate.ts';
import type { HarnessSessionPayload, Session } from '@rucher/carnet';
import { rucherServer } from './rucher.ts';
import type { LaunchPlan } from '../launch-plan.ts';
import type { UndoStep } from '../workspace/undo.ts';

export type { HarnessSessionPayload } from '@rucher/carnet';

export interface HarnessPromptPayload {
  session_id: string;
  cwd?: string | undefined;
  session_title?: string | undefined;
  transcript_path?: string | undefined;
}

export interface HarnessSubagentPayload {
  session_id: string;
  agent_id: string;
  agent_type?: string | undefined;
  cwd?: string | undefined;
  description?: string | undefined;
  agent_transcript_path?: string | undefined;
  // Set when the stop follows a hook that already kept the agent going.
  stop_hook_active?: boolean | undefined;
  // The main session's transcript, from which the subagent's own files are found at its start.
  transcript_path?: string | undefined;
}

export interface HarnessStopPayload {
  session_id: string;
  cwd?: string | undefined;
  failed: boolean;
  transcript_path?: string | undefined;
}

export interface HarnessSessionEndPayload {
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

// What the latest entries of a subagent's transcript show.
export interface SubagentTail {
  compactions: CompactionRecord[];
  context?: number | undefined;
  model?: string | undefined;
}

export interface HarnessToolPayload {
  session_id: string;
  cwd?: string | undefined;
  tool_name?: string | undefined;
  agent_id?: string | undefined;
  agent_type?: string | undefined;
  transcript_path?: string | undefined;
  path?: string | undefined;
  // The call in neutral words, when the payload names a tool.
  call?: ToolCall | undefined;
  // The agent names a launch may mean: description, then prompt.
  launched_names?: string[] | undefined;
  // The effort the caller runs at: the subagent's, else the main's.
  effort?: string | undefined;
  // What a launch asks its agent to run.
  launch_model?: string | undefined;
  launch_effort?: string | undefined;
  // The model's context window, in tokens.
  context_window?: number | undefined;
}

export interface HarnessCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface RunDirectoryRender {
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

export interface HarnessHooks {
  // The variables the harness sets that tie a process to one of its sessions.
  sessionEnv: readonly string[];
  // The variables that say where the harness keeps its conversations.
  configEnv(env: NodeJS.ProcessEnv): Record<string, string | undefined>;
  processId(env: NodeJS.ProcessEnv): number | null;
  sessionIdFromEnvironment(env: NodeJS.ProcessEnv): string | undefined;
  projectDirectory(env: NodeJS.ProcessEnv): string | undefined;
  parseSessionPayload(json: string): HarnessSessionPayload;
  parseStopPayload(json: string): HarnessStopPayload;
  parsePromptPayload(json: string): HarnessPromptPayload;
  parseSubagentPayload(json: string): HarnessSubagentPayload;
  parseSessionEndPayload(json: string): HarnessSessionEndPayload;
  parseToolPayload(json: string): HarnessToolPayload;
  subagentNames(payload: HarnessSubagentPayload): string[];
  // Every compaction in the subagent's own transcript.
  subagentCompactions(payload: HarnessSubagentPayload): CompactionRecord[];
  subagentTail(payload: HarnessSubagentPayload): SubagentTail;
  // Where auto-compaction is expected to start: hooks are not told the real threshold.
  estimatedCompactAt(
    window: number,
    env: NodeJS.ProcessEnv,
    projectDirectory?: string,
    model?: string,
  ): number;
  autoCompactOff(env: NodeJS.ProcessEnv, projectDirectory?: string): boolean;
  subagentInheritsContext(payload: HarnessSubagentPayload): boolean;
  rendersSystemPrompt(source: string): boolean;
  promptTitle(payload: HarnessPromptPayload): string | undefined;
}

export type { TranscriptUsage } from '@rucher/carnet';

export type LiveSession = { kind: 'background'; id: string } | { kind: 'interactive' };

export interface HarnessLaunch {
  command(plan: LaunchPlan, passthrough?: readonly string[]): HarnessCommand;
  // Where the harness is still running the session, if anywhere; undefined when it can't tell.
  liveSession?(sessionId: string, env?: NodeJS.ProcessEnv): LiveSession | undefined;
  attachCommand?(id: string): HarnessCommand;
  renameInstruction(name: string): string;
  transcriptFiles(session: Session, env?: NodeJS.ProcessEnv): string[];
  readTranscript?(path: string, fromOffset: number, maxBytes: number): TranscriptSlice;
  transcriptUsage?(path: string): TranscriptUsage | undefined;
  lastContext?(path: string): number | undefined;
  hasConversation(session: Session, env?: NodeJS.ProcessEnv): boolean;
  // True when the harness carried the parent's conversation on under childId, rather than forking it.
  continues(parent: Session, childId: string, env?: NodeJS.ProcessEnv): boolean;
}

/** Slash command names, each with what holds it: the harness's own, then those of files. */
export interface CommandNames {
  shipped: ReadonlyMap<string, string>;
  files: ReadonlyMap<string, string>;
}

export interface Interface {
  id: string;
  displayName: string;
  mode: Mode;
  // The harness whose files this interface renders and moves; none for the server.
  harness?: string;
  // Registered with the interface.
  dialect?: HarnessDialect;
  // The then steps the interface can run; the others never show as a next step.
  thenPrimitives: readonly ThenPrimitive[];
  renderRunDirectory(workspace: Workspace, env?: NodeJS.ProcessEnv): RunDirectoryRender;
  // The harness's own files kept per run directory, moved when a workspace is renamed.
  relocateProject?(
    from: string,
    to: string,
    env: NodeJS.ProcessEnv,
    mode?: 'move' | 'merge',
  ): ProjectRelocation | null;
  moveTrust?(from: string, to: string | null, env: NodeJS.ProcessEnv): boolean;
  // The slash commands a session in these directories has.
  commandNames?(env: NodeJS.ProcessEnv, directories: readonly string[]): CommandNames;
  hooks?: HarnessHooks;
  launch?: HarnessLaunch;
}

export { DEFAULT_INTERFACE } from '@rucher/protocol';

// Entry points register the harnesses they ship; core knows only the interface contract.
const INTERFACES: Record<string, Interface> = { [rucherServer.id]: rucherServer };

export function registerInterface(iface: Interface): void {
  INTERFACES[iface.id] = iface;
  if (iface.dialect) registerHarness(iface.dialect);
}

export function allInterfaces(): Interface[] {
  return Object.values(INTERFACES);
}

export function interfaceById(id: string): Interface {
  const found = INTERFACES[id];
  if (!found) {
    throw new RucherError(
      'UNKNOWN_INTERFACE',
      `Unknown interface "${id}" (available: ${Object.keys(INTERFACES).join(', ')})`,
    );
  }
  return found;
}

/** The interfaces that work with a harness's files, as workspace.json `harnesses` keys name it. */
export function interfacesOfHarness(harness: string): Interface[] {
  return Object.values(INTERFACES).filter((iface) => iface.harness === harness);
}

/**
 * What reads a session's transcripts: its interface's launch, else, for an interface that runs a
 * harness through its SDK, the launch of that harness's own interface, whose files it shares.
 */
export function sessionFiles(
  session: Pick<Session, 'interface' | 'harness'>,
): HarnessLaunch | undefined {
  const own = INTERFACES[session.interface];
  if (own?.launch) return own.launch;
  if (!session.harness) return undefined;
  return interfacesOfHarness(session.harness).find((iface) => iface.launch)?.launch;
}

export type ConversationFiles = Pick<HarnessLaunch, 'transcriptFiles' | 'lastContext'>;

const CONVERSATIONS: Record<string, ConversationFiles> = {};

/** For a harness with no interface of its own, whose conversations are files all the same. */
export function registerConversationFiles(harness: string, files: ConversationFiles): void {
  CONVERSATIONS[harness] = files;
}

export function conversationFiles(harness: string): ConversationFiles | undefined {
  return CONVERSATIONS[harness] ?? interfacesOfHarness(harness).find((one) => one.launch)?.launch;
}

/** Where the context size of a session's conversation is read: its harness may have no interface. */
export function contextFiles(
  session: Pick<Session, 'interface' | 'harness'>,
): ConversationFiles | undefined {
  return (
    sessionFiles(session) ?? (session.harness ? conversationFiles(session.harness) : undefined)
  );
}

export function harnessHooks(id: string): HarnessHooks {
  const found = interfaceById(id);
  if (!found.hooks) {
    throw new RucherError('INTERFACE_WITHOUT_HOOKS', `${found.displayName} sessions run no hooks`);
  }
  return found.hooks;
}

export function harnessLaunch(id: string): HarnessLaunch {
  const found = interfaceById(id);
  if (!found.launch) {
    throw new RucherError(
      'INTERFACE_CANNOT_LAUNCH',
      `${found.displayName} sessions are not launched from the command line`,
    );
  }
  return found.launch;
}
