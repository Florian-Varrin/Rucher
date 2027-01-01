// Types only: each adapter lives in its harness package (`@rucher/harness-<id>`).
import type * as z from 'zod/v4';
import type { ChatMessageSchema, ChatProgressEvent, EFFORTS } from './server.ts';
import type {
  HarnessCapabilities,
  PermissionCause,
  PermissionQuestion,
  PermissionScope,
  TOOL_CATEGORIES,
  ToolAct,
} from './state.ts';

export type HarnessId = 'claude-code' | 'grok-build';

export type Effort = (typeof EFFORTS)[number];

export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

// What a tool call does, whatever the harness names the tool.
export type ToolAction =
  | 'write-file'
  | 'shell'
  | 'spawn-agent'
  | 'enter-plan'
  | 'question'
  | 'other';

export interface ToolCall {
  action: ToolAction;
  filePath?: string | undefined;
  // A search that returns file content, such as Grep.
  search?: boolean | undefined;
  command?: string | undefined;
  cwd?: string | undefined;
  // What a spawn-agent call starts.
  agentType?: string | undefined;
  fork?: boolean | undefined;
  builtInPlan?: boolean | undefined;
}

// How a harness's own tool starts an agent, for a main that launches them itself.
export interface NativeLauncher {
  tool: string;
  typeParameter: string;
  forkType: string;
  // The agent type that runs a kind cold, and the kind an agent type names.
  coldType(kind: string): string;
  kindOfType(agentType: string): string | undefined;
}

// Rucher's own question tool, for a harness whose own cannot be used.
export const QUESTION_TOOL = 'question_ask';

// What differs from one harness to another outside its adapter.
export interface HarnessDialect {
  // Also names the workspace's notes file for this harness alone.
  id: string;
  displayName: string;
  toolCall(tool: string, input: unknown, cwd?: string): ToolCall;
  // Where the harness keeps its throwaway files, which every agent may write.
  temporaryRoots(env: Record<string, string | undefined>): string[];
  // Instruction files it loads by itself from each repo.
  nativeInstructionFiles: readonly string[];
  // No file brings it the workspace's notes, the per-repo instructions and the list of the repo
  // files it does not load: they go in its system prompt.
  appendsRepoContext?: boolean;
  // Past it a hook's context reaches the model only as a preview.
  hookContextLimit: number;
  questionTool?: string;
  launcher?: NativeLauncher;
  // The vendor prefix of its model ids, which a short label leaves out.
  modelPrefix?: string;
}

export interface ModelInfo {
  id: string;
  label?: string;
  contextWindow?: number;
  default?: boolean;
  // The full id an alias stands for.
  resolved?: string;
  // Empty: the model takes none. Absent: not known.
  efforts?: Effort[];
}

// What the harness declares, as the schema says it, plus what depends on the model.
export interface Capabilities extends HarnessCapabilities {
  effort(model: string): Effort[];
}

export type Access = 'read-only' | 'isolated' | 'main';

// How the commands of a conversation ask the server for their points.
export interface CommandChannel {
  // Its folder: nothing the conversation runs may write there, `writable` aside.
  directory: string;
  // The one folder a sandboxed command must be able to write.
  writable: string;
  // Holds something only while a command the adapter noted has not started.
  notes: string;
  // Runs `rucher`.
  rucher: readonly string[];
}

export interface StartOpts {
  cwd: string;
  dirs: string[];
  model?: string;
  effort?: Effort;
  // The harness's own conversation id, when it accepts one: a main's is its Carnet session id.
  sessionId?: string;
  systemAppend: string;
  // Added to the agent's environment.
  env?: Record<string, string>;
  // The Carnet agent this runner is; absent for a main. The server sends its first message.
  agent?: { session: string; id: number };
  // The workspace's, for a harness that writes files of its own there.
  runDirectory?: string;
  // A fork resumes its parent up to this harness message id instead of its whole conversation.
  forkAt?: string;
  // The Rucher MCP over HTTP; the token is the agent's identity.
  mcp: { url: string; token: string };
  access: Access;
  // Where the agent may write, whatever its access: the guard denies the rest.
  roots: string[];
  // Set when heavy commands reserve their points.
  commands?: CommandChannel;
  // The harness's own permission mode, picked by the autonomy profile.
  permissionMode: string;
  // A request: the harness's own config may override it, the effective value comes back in `context`.
  compactAt?: number;
  // Ask for `suggestion` events; only set when the harness has `capabilities.promptSuggestions`.
  suggest?: boolean;
  // True: leave the harness's own memory on. Absent or false: off when the harness has that setting.
  harnessMemory?: boolean;
}

// The conversation's context against its compaction threshold; compactAt is absent when
// auto-compaction is off or unknown.
export interface ContextGauge {
  tokens: number;
  compactAt?: number;
  window?: number;
  autoCompact: boolean;
}

// Read on demand, mid-turn included: a turn's usage event comes only at its end.
export interface LiveUsage {
  context?: ContextGauge;
  // Input and output of the turn in progress.
  turnTokens: number;
}

// `at` is when the transcript recorded the entry, when it did.
export type HistoryEntry = Omit<z.infer<typeof ChatMessageSchema>, 'at'> & { at?: string };

export interface HistoryPage {
  messages: HistoryEntry[];
  start: number;
  total: number;
  restarted?: true;
}

export interface HistoryQuery {
  limit: number;
  // The most entries an `after` page returns; the limit when absent.
  afterMax?: number;
  before?: string;
  after?: string;
}

// A conversation as `chat.history` gives it, by its harness id and folder.
export type HistoryReader = (ref: string, cwd: string, query: HistoryQuery) => Promise<HistoryPage>;

// The binary a harness runs, with the versions its adapter supports.
export interface HarnessBinary {
  name: string;
  path: string;
  version: string | null;
  // Where it was found.
  source: string;
  minimum: string | null;
  // The first version past the supported range.
  below?: string;
  why?: string;
  // What brings it into the range.
  fix?: string;
}

export interface Harness {
  id: HarnessId;
  // Absent: the server's main harness is then read by the reader the server is given.
  history?: HistoryReader;
  binary?: HarnessBinary;
  // It gives a conversation the session's state itself, at its start, its resume and after a
  // compaction, as through a hook. Absent: the server puts it ahead of a message.
  givesSessionState?: boolean;
  // It does not compact by itself at `StartOpts.compactAt`: the server asks between two turns.
  serverCompacts?: boolean;
  // Why no agent can run on it now, such as not installed or not connected; undefined when one can.
  unusable?(): Promise<string | undefined>;
  capabilities: Capabilities;
  // Its sessions ask the person with `QUESTION_TOOL`.
  asksThroughRucher?: boolean;
  models(): Promise<ModelInfo[]>;
  start(opts: StartOpts): Runner;
  resume(id: string, opts: StartOpts): Runner;
  fork?(parentId: string, opts: StartOpts): Runner;
  // Its commands that empty the conversation, which Carnet's session is bound to.
  clearCommands?: readonly string[];
  // The highest image number in a conversation's record; 0 when it has none.
  lastImage?(id: string, cwd: string): number;
  // Removes what it keeps on disk for an agent that is over; a later start makes it again.
  discardAgent?(agent: { session: string; id: number }, runDirectory?: string): void;
}

// A command or skill the harness runs when a message starts with `/<name>`.
export interface HarnessCommand {
  name: string;
  description: string;
  // Its arguments, as the harness hints them.
  args?: string;
  aliases?: string[];
}

export interface RunnerInput {
  // A uuid: with `capabilities.delivery`, the runner reports the message `delivered` under it.
  id?: string;
  text: string;
  // `number`: the one of its label, 1 and up in order when absent.
  images?: { mediaType: string; data: string; number?: number | undefined }[];
}

export interface Runner {
  readonly id: string;
  // The conversation id on the harness side, recorded as the session's harness_ref.
  readonly harnessRef: Promise<string>;
  send(input: RunnerInput): Promise<void>;
  interrupt(): Promise<void>;
  // keepProcesses: what the conversation left running is meant to stay.
  close(options?: { keepProcesses?: boolean }): Promise<void>;
  events(): AsyncIterable<RunnerEvent>;
  // Answers a `permission` event; false when that request is no longer pending. answers go to an
  // allowed question, by the index of each question in the event's `question`.
  resolvePermission(
    id: string,
    allow: boolean,
    reason?: string,
    answers?: Record<string, string | string[]>,
    scope?: PermissionScope,
  ): boolean;
  compact?(focus?: string): Promise<void>;
  // Adds a message to the running turn. delivered: the harness took it, and its read still comes as
  // the `delivered` event. requeue: it did not.
  steer?(input: RunnerInput): Promise<'delivered' | 'requeue'>;
  // Takes back a message the model has not read; false when it is too late.
  withdraw?(id: string): Promise<boolean>;
  // What a message may call by name; undefined when the harness does not say.
  commands?(): Promise<HarnessCommand[] | undefined>;
  setEffort?(effort: Effort): Promise<void>;
  readUsage?(): Promise<LiveUsage>;
}

export type RunnerEvent =
  | { type: 'delta'; messageId: string; text: string }
  // A turn's end ends it too.
  | { type: 'progress'; doing: ChatProgressEvent['doing']; category?: ToolCategory }
  // `synthetic`: written by the harness itself, such as an API error, not by the model.
  | {
      type: 'message';
      messageId: string;
      role: 'assistant' | 'user';
      text: string;
      synthetic?: boolean;
    }
  // The model reads this message now: the events before it came first, the ones after it next.
  // before: the message or tool call already told that the message was read ahead of.
  | { type: 'delivered'; id: string; before?: string }
  | { type: 'reasoning'; messageId: string; text: string; durationMs?: number }
  | {
      type: 'tool';
      id: string;
      name: string;
      // The call in words, and its kind, for a client that does not know the tool.
      line: string;
      category: ToolCategory;
      target?: string;
      act?: ToolAct;
      args?: string;
      // The harness's own input, whole; null on the result of a call already announced.
      raw: unknown;
      status: 'started' | 'done' | 'failed';
      output?: unknown;
    }
  | {
      type: 'permission';
      id: string;
      tool: string;
      line: string;
      category: ToolCategory;
      target?: string;
      act?: ToolAct;
      args?: string;
      raw: unknown;
      toolCallId: string;
      question?: PermissionQuestion;
      reason?: string;
      cause?: PermissionCause;
      sessionGrants?: string[];
    }
  // The runner settled a pending permission itself, on an interrupt or an abort.
  | { type: 'permission-cancelled'; id: string }
  | {
      type: 'usage';
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      // What the turn's first and last model calls read; the counts above add up every call.
      firstContextTokens?: number;
      lastContextTokens?: number;
      costUsd?: number;
    }
  | { type: 'activity'; activity: 'working' | 'waiting' }
  | { type: 'error'; message: string }
  // The account is out of tokens and the turn under way failed for it, sent before its end.
  // `until`: when they are back, if known. `models`: a word of the ids it covers; absent for all.
  | { type: 'out-of-tokens'; until?: string; models?: string[] }
  // A compaction starts or ends, in a turn or between two; `error` when it failed.
  | { type: 'compacting'; active: boolean; error?: string }
  // The conversation was compacted; `id` is its entry's in the harness's transcript.
  | {
      type: 'compacted';
      id: string;
      trigger: 'manual' | 'auto';
      preTokens?: number;
      postTokens?: number;
    }
  | ({ type: 'context' } & ContextGauge)
  // The next message the human might send, after the turn it follows ended.
  | { type: 'suggestion'; text: string }
  // What the harness runs, once it says.
  | { type: 'run'; model?: string; effort?: string; permissionMode?: string }
  // The end of a turn; the runner stays open for the next message until closed.
  // `refused`: the harness rejects what it was asked, and would again.
  | { type: 'turn-end'; reason: 'done' | 'interrupted' | 'failed'; refused?: true };
