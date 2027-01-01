import { spawnSync } from 'node:child_process';
import { randomUUID, type UUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type CanUseTool,
  getSessionMessages,
  type HookCallback,
  type HookInput,
  type Options,
  type PermissionResult,
  type PermissionUpdate,
  query,
  type Query,
  type SDKControlGetContextUsageResponse,
  type SDKMessage,
  type SDKRateLimitInfo,
  type SDKUserMessage,
  type SlashCommand,
  type ModelInfo as SdkModel,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  Access,
  Capabilities,
  ContextGauge,
  Effort,
  Harness,
  HarnessCommand,
  LiveUsage,
  PermissionCause,
  Runner,
  RunnerEvent,
  RunnerInput,
  StartOpts,
} from '@rucher/protocol';
import { imageMark, RucherError } from '@rucher/protocol';
import { AsyncQueue, withoutSessionEnv } from '@rucher/core';
import { PROCESS_MARK, realPathStrict, rucherPaths } from '@rucher/system';
import { claudeProjectFolder, projectsDirectory } from '../claude-code-store.ts';
import { ConversationCache } from './conversation.ts';
import { withoutWrapper } from '../command-wrapper.ts';
import { commandShell } from './command-shell.ts';
import { ModelCatalogue } from './models.ts';
import { spawnReporting } from './spawn.ts';
import { answersByText, categoryOf, describeTool, questionOf, type ToolLine } from './tool-line.ts';
import { wireUuid } from './wire-uuid.ts';
import {
  type HistoryMessage,
  type HistoryPage,
  type HistoryQuery,
  type HistoryRecord,
  pageOf,
  textOf,
} from './history.ts';
import { lastImageNumber } from '../claude-code-transcript.ts';

export type { HistoryMessage, HistoryPage, HistoryQuery };

const SUBAGENTS =
  'Subagents, forks and background agents are not available here: the Rucher server runs the agents';
const OUT_OF_CONTRACT = (what: string) =>
  `${what} is not available here: the Rucher server owns it`;

// Tools that start work Rucher cannot see or move the cwd out of its contract.
const BLOCKED: Record<string, string> = {
  Agent: SUBAGENTS,
  Task: SUBAGENTS,
  Workflow: 'Workflows are not available here: the Rucher server runs the agents',
  RemoteTrigger: OUT_OF_CONTRACT('Starting cloud agents'),
  CronCreate: OUT_OF_CONTRACT('Self-scheduled turns'),
  ScheduleWakeup: OUT_OF_CONTRACT('Self-scheduled turns'),
  EnterWorktree: OUT_OF_CONTRACT('Moving to another worktree'),
  ExitWorktree: OUT_OF_CONTRACT('Moving to another worktree'),
};
export const BLOCKED_TOOLS = Object.keys(BLOCKED);

// session is the Carnet session; agent is absent for its main.
export interface ClaudeCodeHooks {
  // Undefined lets the call through to Claude Code's own rules. fenced: the agent's shell runs in
  // the OS sandbox, so the guard need not parse its redirects.
  preToolUse(call: {
    session: string;
    agent?: number;
    tool: string;
    input: unknown;
    cwd: string;
    roots: string[];
    access: Access;
    fenced: boolean;
  }): { decision: 'deny'; reason: string } | undefined;
  // Set while heavy commands reserve their points: `command` was asked for under `rucher run`, and
  // reserves once it starts.
  commandNoted?(session: string, agent: number | undefined, command: string): void;
  // Context the model reads with the tool's result, within the same turn.
  postToolUse(session: string, agent: number | undefined): string | undefined;
  // Context after a compaction or a clear, as the interactive SessionStart hook gives it.
  sessionStart(session: string, source: string, agent: number | undefined): string | undefined;
  // What an agent keeps when Claude Code compacts its conversation. Absent for a main.
  preCompact?(session: string, agent: number | undefined): string | undefined;
  // A reason keeps the agent going instead of stopping; its main is never held.
  stop(session: string, agent: number | undefined): string | undefined;
  // The conversation's process has started, carrying `PROCESS_MARK=mark` for all it starts.
  processStarted?(session: string, agent: number | undefined, pid: number, mark: string): void;
}

export interface ClaudeCodeHarnessOptions {
  // The user's own claude binary.
  path: string;
  env: NodeJS.ProcessEnv;
  hooks: ClaudeCodeHooks;
  // Whether the OS sandbox can fence an agent's shell; probed when absent.
  writeFence?: boolean;
}

const CAPABILITIES: Omit<Capabilities, 'effort'> = {
  fork: true,
  resume: true,
  steer: 'full',
  permission: 'hook',
  permissionModes: ['default', 'auto', 'acceptEdits', 'plan'],
  worktree: 'rucher',
  recovery: ['resume', 'fork'],
  multiRoot: true,
  writeFence: true,
  subagents: false,
  images: true,
  cost: true,
  compact: true,
  compactFocus: true,
  reasoning: true,
  delivery: true,
  setCompactAt: true,
  promptSuggestions: true,
  tellsCommandEnd: true,
};

const READ_TIMEOUT_MS = 2000;
// The catalogue is read from a process started for it.
const CATALOGUE_TIMEOUT_MS = 15_000;

// `/clear` starts another conversation, which the session would not follow.
const CLEAR_COMMANDS = ['clear', 'reset', 'new'];

// Undefined when the harness does not answer in time or fails: such a read is informative.
async function readInTime<T>(
  read: () => Promise<T>,
  limit = READ_TIMEOUT_MS,
): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, limit, undefined);
  });
  try {
    return await Promise.race([read(), timeout]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

type MessageContent = SDKUserMessage['message']['content'];

// Claude Code takes the last block as what was typed, so the text stays whole and comes last. Each
// image follows the label that its mark in the text names.
function messageContent({ text, images = [] }: RunnerInput): MessageContent {
  if (images.length === 0) return text;
  return [
    ...images.flatMap((image, index) => [
      { type: 'text' as const, text: imageMark(image.number ?? index + 1) },
      {
        type: 'image' as const,
        source: {
          type: 'base64' as const,
          media_type: image.mediaType as 'image/png',
          data: image.data,
        },
      },
    ]),
    ...(text.trim() ? [{ type: 'text' as const, text }] : []),
  ];
}

// What a message can call from a client: nothing bound to a terminal, internal (`__name`), or that
// a `/name` cannot spell.
export function clientCommands(
  commands: readonly SlashCommand[],
  terminal: ReadonlySet<string>,
): HarnessCommand[] {
  return commands
    .filter(({ name }) => name !== 'clear' && !terminal.has(name) && !/^_|\s/.test(name))
    .map(({ name, description, argumentHint, aliases }) => ({
      name,
      description,
      ...(argumentHint ? { args: argumentHint } : {}),
      ...(aliases?.length ? { aliases } : {}),
    }));
}

export function gaugeOf(usage: SDKControlGetContextUsageResponse): ContextGauge {
  const compactAt = usage.isAutoCompactEnabled
    ? (usage.autoCompactThreshold ?? usage.rawMaxTokens)
    : undefined;
  return {
    tokens: usage.totalTokens,
    ...(compactAt ? { compactAt } : {}),
    ...(usage.rawMaxTokens ? { window: usage.rawMaxTokens } : {}),
    autoCompact: usage.isAutoCompactEnabled,
  };
}

function toSdkMode(mode: string): NonNullable<Options['permissionMode']> {
  if (!CAPABILITIES.permissionModes.includes(mode)) {
    throw new RucherError('CONFIG_INVALID', `Claude Code has no permission mode "${mode}"`);
  }
  return mode as NonNullable<Options['permissionMode']>;
}

type Run = (command: string, args: string[]) => { status: number | null };

const probe: Run = (command, args) => spawnSync(command, args, { stdio: 'ignore', timeout: 3000 });

// bwrap and socat on the PATH are not enough: a host that restricts user namespaces (an AppArmor
// policy) passes them yet fails every sandboxed command, so a user namespace is tried too.
export function sandboxAvailable(platform: string = process.platform, run: Run = probe): boolean {
  if (platform === 'darwin') return true;
  if (platform !== 'linux') return false;
  return (
    run('bwrap', ['--version']).status === 0 &&
    run('socat', ['-V']).status === 0 &&
    run('unshare', ['--user', '--map-root-user', 'true']).status === 0
  );
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// A bare allowedTools entry makes the SDK warn that canUseTool is shadowed, so the flag settings
// carry the allow rules. Edit rules cover the file tools; `//` makes the path absolute.
function ownAllowRules(roots: string[]): string[] {
  return roots.map((root) => `Edit(/${root}${isDirectory(root) ? '/**' : ''})`);
}

function inside(path: string, directory: string): boolean {
  return path === directory || path.startsWith(`${directory}/`);
}

function keysDenied(env: NodeJS.ProcessEnv): string[] {
  const path = join(rucherPaths(env).config, 'keys.json');
  try {
    const real = realPathStrict(path);
    return real === path ? [path] : [path, real];
  } catch {
    return [path];
  }
}

// The shell may write only where the agent's contract says.
// Whether the working directories are writable in the sandbox by default is unverified: the ones
// holding no root of the agent, the main checkout among them, are denied outright.
function sandboxOf(opts: StartOpts, env: NodeJS.ProcessEnv): NonNullable<Options['sandbox']> {
  const writable = [...opts.roots, ...(opts.commands ? [opts.commands.writable] : [])];
  const denyWrite = opts.dirs.filter((dir) => !opts.roots.some((root) => inside(root, dir)));
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    filesystem: {
      allowWrite: writable,
      denyRead: keysDenied(env),
      ...(denyWrite.length > 0 ? { denyWrite } : {}),
    },
  };
}

function settingsPlugins(path: string): string[] {
  try {
    const settings = JSON.parse(readFileSync(path, 'utf8')) as {
      enabledPlugins?: Record<string, unknown>;
    };
    return Object.keys(settings.enabledPlugins ?? {});
  } catch {
    return [];
  }
}

// Only the launcher injects the rucher plugin; this turns off an old marketplace install of it,
// in the user's settings or a project's, of the cwd or of a repo.
export function rucherPluginsOff(
  env: NodeJS.ProcessEnv,
  directories: readonly string[],
): Record<string, false> {
  const user = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude');
  const files = [
    join(user, 'settings.json'),
    ...directories.flatMap((directory) => [
      join(directory, '.claude', 'settings.json'),
      join(directory, '.claude', 'settings.local.json'),
    ]),
  ];
  return Object.fromEntries(
    files
      .flatMap(settingsPlugins)
      .filter((key) => key.startsWith('rucher@'))
      .map((key) => [key, false]),
  );
}

function deny(reason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: 'deny' as const,
      permissionDecisionReason: reason,
    },
  };
}

export function sessionOptions(
  harness: ClaudeCodeHarnessOptions,
  opts: StartOpts,
  runner: { canUseTool: CanUseTool; session: string; onEffort?: (level: string) => void },
): Options {
  const session = opts.agent?.session ?? runner.session;
  const agent = opts.agent?.id;
  const permissionMode = toSdkMode(opts.permissionMode);
  // The cwd must itself be a write root: an agent running in the shared run directory would
  // otherwise get a sandbox that leaves that whole directory writable.
  const fenced =
    harness.writeFence === true &&
    agent !== undefined &&
    opts.access !== 'main' &&
    opts.roots.some((root) => inside(opts.cwd, root));
  // A subagent's effort is not the conversation's.
  const noteEffort = (input: HookInput) => {
    if (input.agent_id === undefined && input.effort) runner.onEffort?.(input.effort.level);
  };
  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    noteEffort(input);
    const blocked = BLOCKED[input.tool_name];
    if (blocked) return deny(blocked);
    const verdict = harness.hooks.preToolUse({
      session,
      ...(agent === undefined ? {} : { agent }),
      tool: input.tool_name,
      input: input.tool_input,
      cwd: input.cwd,
      roots: opts.roots,
      access: opts.access,
      fenced,
    });
    if (verdict !== undefined) return deny(verdict.reason);
    const { hooks } = harness;
    return withoutWrapper(
      input.tool_name,
      input.tool_input,
      hooks.commandNoted && ((command) => hooks.commandNoted!(session, agent, command)),
    );
  };
  const sessionStart: HookCallback = async (input) => {
    // A subagent's start or compaction is not the conversation's.
    if (input.hook_event_name !== 'SessionStart' || input.agent_id !== undefined) return {};
    const context = harness.hooks.sessionStart(session, input.source, agent);
    return context
      ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }
      : {};
  };
  const postToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse') return {};
    // An agent's subagent must not take what is meant for the agent.
    if (agent !== undefined && input.agent_id !== undefined) return {};
    const context = harness.hooks.postToolUse(session, agent);
    return context
      ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: context } }
      : {};
  };
  const stop: HookCallback = async (input) => {
    if (input.hook_event_name !== 'Stop') return {};
    noteEffort(input);
    if (input.stop_hook_active) return {};
    const reason = harness.hooks.stop(session, agent);
    return reason ? { decision: 'block', reason } : {};
  };
  const preCompact: HookCallback = async (input) => {
    // A subagent's compaction is not the conversation's; a focus already given stays.
    if (input.hook_event_name !== 'PreCompact' || input.agent_id !== undefined) return {};
    if (input.custom_instructions?.trim()) return {};
    const text = harness.hooks.preCompact?.(session, agent);
    return text ? { systemMessage: text } : {};
  };
  return {
    pathToClaudeCodeExecutable: harness.path,
    cwd: opts.cwd,
    additionalDirectories: opts.dirs,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.effort ? { effort: opts.effort } : {}),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: opts.systemAppend },
    settingSources: ['user', 'project', 'local'],
    // The flag tier: managed settings and CLAUDE_CODE_AUTO_COMPACT_WINDOW still win.
    settings: {
      enabledPlugins: rucherPluginsOff(harness.env, [opts.cwd, ...opts.dirs]),
      // The 5.5 models send their thinking omitted unless asked for a summary.
      showThinkingSummaries: true,
      // The server resumes after a usage limit, never the two of them.
      autoContinueAtUsageLimit: false,
      ...(opts.compactAt ? { autoCompactWindow: opts.compactAt } : {}),
      ...(opts.harnessMemory === true ? {} : { autoMemoryEnabled: false }),
      permissions: {
        allow: ['mcp__rucher', ...(agent === undefined ? [] : ownAllowRules(opts.roots))],
      },
    },
    settingsDelivery: 'initialize',
    // Omitted, the SDK picks its own default, whatever the profile asks.
    permissionMode,
    ...(permissionMode === 'auto' ? { askWhenAutoModeCannotCheck: true } : {}),
    canUseTool: runner.canUseTool,
    disallowedTools: BLOCKED_TOOLS,
    ...(fenced ? { sandbox: sandboxOf(opts, harness.env) } : {}),
    hooks: {
      PreToolUse: [{ hooks: [preToolUse] }],
      PostToolUse: [{ hooks: [postToolUse] }],
      SessionStart: [{ hooks: [sessionStart] }],
      Stop: [{ hooks: [stop] }],
      PreCompact: [{ hooks: [preCompact] }],
    },
    mcpServers: {
      rucher: {
        type: 'http',
        url: opts.mcp.url,
        headers: { Authorization: `Bearer ${opts.mcp.token}` },
      },
    },
    includePartialMessages: true,
    ...(opts.suggest ? { promptSuggestions: true } : {}),
    // Each prompt comes back in the stream where the model reads it, a mid-turn one included.
    extraArgs: { 'replay-user-messages': null },
    env: {
      ...withoutSessionEnv(harness.env),
      ...opts.env,
      ...(opts.commands ? commandShell(opts.commands, { ...harness.env, ...opts.env }) : {}),
      // Repos are added directories: without it Claude Code skips their CLAUDE.md.
      CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
    },
  };
}

type OutOfTokens = Extract<RunnerEvent, { type: 'out-of-tokens' }>;

// A limit that blocks: neither a warning, nor a request that paid extra usage serves.
function blocks(info: SDKRateLimitInfo): boolean {
  if (info.status !== 'rejected') return false;
  return !(info.isUsingOverage || (info.overageStatus && info.overageStatus !== 'rejected'));
}

const LIMIT_MODELS: Partial<Record<NonNullable<SDKRateLimitInfo['rateLimitType']>, string>> = {
  seven_day_opus: 'opus',
  seven_day_sonnet: 'sonnet',
};

// The unit is not typed: one that makes no sense is unknown.
function resetTime(resetsAt: number | undefined, now: number): string | undefined {
  if (resetsAt === undefined) return undefined;
  const at = resetsAt < 1e11 ? resetsAt * 1000 : resetsAt;
  const sensible = at > now && at - now <= 32 * 24 * 3_600_000;
  return sensible ? new Date(at).toISOString() : undefined;
}

function outOfTokens(info: SDKRateLimitInfo, now: number): OutOfTokens {
  const until = resetTime(info.resetsAt, now);
  const model = info.rateLimitType && LIMIT_MODELS[info.rateLimitType];
  return {
    type: 'out-of-tokens',
    ...(until ? { until } : {}),
    ...(model ? { models: [model] } : {}),
  };
}

type Progress = Extract<RunnerEvent, { type: 'progress' }>;
type StreamedBlock = Extract<
  Extract<SDKMessage, { type: 'stream_event' }>['event'],
  { type: 'content_block_start' }
>['content_block'];

function progressOf(block: StreamedBlock): Progress | undefined {
  switch (block.type) {
    case 'thinking':
    case 'redacted_thinking':
      return { type: 'progress', doing: 'thinking' };
    case 'text':
      return { type: 'progress', doing: 'writing' };
    case 'tool_use':
      return { type: 'progress', doing: 'call', category: categoryOf(block.name) };
    default:
      return undefined;
  }
}

// Written by Claude Code itself: a usage limit, an API error, a resume's filler.
function isSynthetic(message: Extract<SDKMessage, { type: 'assistant' }>): boolean {
  return message.error !== undefined || message.message.model === '<synthetic>';
}

// SDK messages to runner events. Deltas and messages carry the API message id from message_start,
// so a client joins the streamed text to the message it becomes. A thinking block is timed on the
// stream, since the assistant message that carries it has no duration.
export function createTranslator(
  now: () => number = Date.now,
): (message: SDKMessage) => RunnerEvent[] {
  const tools = new Map<string, { name: string } & ToolLine>();
  const thoughts: number[] = [];
  let thinkingSince: number | undefined;
  let streaming: string | undefined;
  let writing = false;
  let context: { first: number; last: number } | undefined;
  // The last limit that blocks, and whether this turn was refused for one.
  let limit: SDKRateLimitInfo | undefined;
  let refused = false;
  const written = (): RunnerEvent[] => {
    if (!writing) return [];
    writing = false;
    return [{ type: 'progress', doing: null }];
  };
  return (message) => {
    switch (message.type) {
      case 'stream_event': {
        if (message.parent_tool_use_id) return [];
        const event = message.event;
        if (event.type === 'message_start') {
          streaming = event.message.id;
          // A retried call leaves its block unfinished.
          return written();
        }
        if (event.type === 'content_block_start') {
          if (event.content_block.type === 'thinking') thinkingSince = now();
          const progress = progressOf(event.content_block);
          if (!progress) return [];
          writing = true;
          return [progress];
        }
        if (event.type === 'content_block_stop') {
          if (thinkingSince !== undefined) {
            thoughts.push(now() - thinkingSince);
            thinkingSince = undefined;
          }
          return written();
        }
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          return [{ type: 'delta', messageId: streaming ?? message.uuid, text: event.delta.text }];
        }
        return [];
      }
      case 'rate_limit_event':
        limit = blocks(message.rate_limit_info) ? message.rate_limit_info : undefined;
        return [];
      case 'assistant': {
        if (message.parent_tool_use_id) return [];
        if (message.error === 'rate_limit') refused = true;
        const messageId = message.message.id ?? message.uuid;
        const { usage } = message.message;
        const read =
          (usage?.input_tokens ?? 0) +
          (usage?.cache_read_input_tokens ?? 0) +
          (usage?.cache_creation_input_tokens ?? 0);
        // A message Claude Code writes itself reads nothing.
        if (read > 0) context = { first: context?.first ?? read, last: read };
        const events: RunnerEvent[] = [];
        for (const block of message.message.content) {
          if (block.type === 'thinking') {
            const durationMs = thoughts.shift();
            if (block.thinking) {
              events.push({
                type: 'reasoning',
                messageId,
                text: block.thinking,
                ...(durationMs === undefined ? {} : { durationMs }),
              });
            }
          }
          if (block.type !== 'tool_use') continue;
          const described = describeTool(block.name, block.input);
          tools.set(block.id, { name: block.name, ...described });
          events.push({
            type: 'tool',
            id: block.id,
            name: block.name,
            ...described,
            raw: block.input,
            status: 'started',
          });
        }
        const text = textOf(message.message.content);
        const synthetic = isSynthetic(message);
        if (text) {
          events.push({
            type: 'message',
            messageId,
            role: 'assistant',
            text,
            ...(synthetic ? { synthetic } : {}),
          });
        }
        return events;
      }
      case 'user': {
        if (message.parent_tool_use_id) return [];
        const content = message.message.content;
        if (!Array.isArray(content)) return [];
        const events: RunnerEvent[] = [];
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          const known = tools.get(block.tool_use_id);
          events.push({
            type: 'tool',
            id: block.tool_use_id,
            ...(known ?? { name: '', line: 'uses a tool', category: 'other' as const }),
            raw: null,
            status: block.is_error ? 'failed' : 'done',
            output: block.content,
          });
          tools.delete(block.tool_use_id);
        }
        return events;
      }
      case 'prompt_suggestion':
        return [{ type: 'suggestion', text: message.suggestion }];
      case 'system':
        if (message.subtype === 'api_retry') return written();
        if (message.subtype === 'init') {
          return [
            {
              type: 'run',
              model: message.model,
              ...(message.permissionMode ? { permissionMode: message.permissionMode } : {}),
            },
          ];
        }
        if (message.subtype === 'status') {
          if (message.status === 'compacting') return [{ type: 'compacting', active: true }];
          if (message.compact_result === undefined) return [];
          return [
            {
              type: 'compacting',
              active: false,
              ...(message.compact_result === 'failed'
                ? { error: message.compact_error || 'no reason given' }
                : {}),
            },
          ];
        }
        if (message.subtype === 'compact_boundary') {
          const { trigger, pre_tokens, post_tokens } = message.compact_metadata;
          return [
            {
              type: 'compacted',
              id: message.uuid,
              trigger,
              preTokens: pre_tokens,
              ...(post_tokens === undefined ? {} : { postTokens: post_tokens }),
            },
          ];
        }
        return [];
      case 'result': {
        streaming = undefined;
        writing = false;
        thinkingSince = undefined;
        thoughts.length = 0;
        const turn = context;
        context = undefined;
        const failed = message.subtype !== 'success' || message.is_error;
        // An API error comes as the text of the turn.
        const cause = message.subtype === 'success' ? message.result : message.errors?.join('; ');
        const limited =
          failed &&
          (refused ||
            message.terminal_reason === 'blocking_limit' ||
            (message.subtype === 'success' && message.api_error_status === 429));
        refused = false;
        return [
          {
            type: 'usage',
            inputTokens: message.usage.input_tokens,
            outputTokens: message.usage.output_tokens,
            cacheReadTokens: message.usage.cache_read_input_tokens,
            ...(turn ? { firstContextTokens: turn.first, lastContextTokens: turn.last } : {}),
            costUsd: message.total_cost_usd,
          },
          ...(limited && limit ? [outOfTokens(limit, now())] : []),
          ...(failed && cause ? [{ type: 'error' as const, message: cause }] : []),
          { type: 'turn-end', reason: failed ? 'failed' : 'done' },
        ];
      }
      default:
        return [];
    }
  };
}

// The sent messages the model has read by this point of the stream: its own replay, or a message
// that names those its turn answers (all a merged batch or a slash command may give).
export function readIds(message: SDKMessage): string[] {
  const { type, uuid, isReplay, user_message_uuids } = message as {
    type: string;
    uuid?: string;
    isReplay?: boolean;
    user_message_uuids?: string[];
  };
  return [
    ...(user_message_uuids ?? []),
    ...(type === 'user' && isReplay && uuid !== undefined ? [uuid] : []),
  ];
}

// Fields the SDK passes to canUseTool at runtime but does not type.
interface AskDetails {
  decisionReason?: string;
  decisionReasonType?: string;
  matchedAskRule?: unknown;
  autoModeUnchecked?: boolean;
  suppressAlwaysAllowRule?: boolean;
  suggestions?: PermissionUpdate[];
  toolUseID: string;
}

export function causeOf(tool: string, details: AskDetails): PermissionCause {
  if (tool === 'AskUserQuestion') return 'question';
  if (details.autoModeUnchecked) return 'unchecked';
  if (details.matchedAskRule || details.decisionReasonType === 'rule') return 'rule';
  if (details.decisionReasonType === 'classifier') return 'denials';
  return 'mode';
}

// A mode change would override the profile's, a removal would undo the user's own rules, and a
// replacement would wipe the session allows granted earlier.
function sessionUpdates(suggestions: PermissionUpdate[]): PermissionUpdate[] {
  return suggestions
    .filter((update) => update.type !== 'setMode' && !update.type.startsWith('remove'))
    .map((update): PermissionUpdate => {
      const kept =
        update.type === 'replaceRules' ? { ...update, type: 'addRules' as const } : update;
      return { ...kept, destination: 'session' };
    });
}

function ruleText(update: PermissionUpdate): string[] {
  if (update.type === 'addDirectories') return update.directories.map((d) => `directory ${d}`);
  if (update.type === 'addRules' || update.type === 'replaceRules') {
    return update.rules.map((r) =>
      r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName,
    );
  }
  return [];
}

// What "allow for the session" would grant; undefined when it must not be offered.
export function sessionGrants(tool: string, details: AskDetails): string[] | undefined {
  if (tool === 'AskUserQuestion') return undefined;
  if (details.suppressAlwaysAllowRule || details.autoModeUnchecked) return undefined;
  const grants = sessionUpdates(details.suggestions ?? []).flatMap(ruleText);
  return grants.length > 0 ? grants : undefined;
}

// AskUserQuestion reads its answers from the input the permission hands back.
export function permissionResult(
  input: Record<string, unknown>,
  allow: boolean,
  reason?: string,
  answers?: Record<string, string>,
  session?: PermissionUpdate[],
): PermissionResult {
  if (!allow) return { behavior: 'deny', message: reason ?? 'Denied from a Rucher client' };
  const updates = session ? sessionUpdates(session) : [];
  return {
    behavior: 'allow',
    ...(answers ? { updatedInput: { ...input, answers } } : {}),
    ...(updates.length > 0 ? { updatedPermissions: updates } : {}),
  };
}

type Start = { kind: 'start' } | { kind: 'resume'; id: string } | { kind: 'fork'; parent: string };

function conversationOptions(start: Start, opts: StartOpts): Partial<Options> {
  if (start.kind === 'resume') return { resume: start.id };
  if (start.kind === 'fork') {
    return {
      resume: start.parent,
      forkSession: true,
      ...(opts.forkAt ? { resumeSessionAt: opts.forkAt } : {}),
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    };
  }
  return opts.sessionId ? { sessionId: opts.sessionId } : {};
}

export class ClaudeCodeRunner implements Runner {
  readonly id: string;
  readonly harnessRef: Promise<string>;
  private readonly input = new AsyncQueue<SDKUserMessage>();
  private readonly output = new AsyncQueue<RunnerEvent>();
  private readonly pending = new Map<
    string,
    {
      input: Record<string, unknown>;
      suggestions: PermissionUpdate[];
      resolve: (result: PermissionResult) => void;
    }
  >();
  // Messages sent with an id, until the model reads them.
  // By the uuid Claude Code was given: the message's own id.
  private readonly unread = new Map<string, string>();
  private readonly takenBack = new Map<string, number>();
  private readonly translate = createTranslator();
  // The commands Claude Code ties to a terminal, as each turn's init message names them.
  private terminalCommands: ReadonlySet<string> = new Set();
  private readonly query: Query;
  private resolveRef: ((id: string) => void) | undefined;
  private explain: ((message: string) => Promise<string>) | undefined;
  private exited: () => Promise<void> = () => Promise.resolve();
  // The SDK reports an interrupted turn as an error result.
  private interrupted = false;
  private effort: string | undefined;
  // The turn's API calls by message id: a message comes once per content block.
  private readonly turnUsage = new Map<string, number>();
  // The first limit and window of a conversation can be wrong until it has answered.
  private answered = false;

  constructor(
    harness: ClaudeCodeHarnessOptions,
    opts: StartOpts,
    start: Start,
    catalogue: ModelCatalogue,
  ) {
    // A fork without a chosen id learns it from the harness.
    const known = start.kind === 'resume' ? start.id : opts.sessionId;
    this.id = known ?? randomUUID();
    this.harnessRef = known
      ? Promise.resolve(known)
      : new Promise((resolve) => {
          this.resolveRef = resolve;
        });
    const options = sessionOptions(harness, opts, {
      session: this.id,
      canUseTool: (tool, input, options) =>
        this.ask(tool, input, options.signal, options as typeof options & AskDetails),
      onEffort: (level) => {
        if (level === this.effort) return;
        this.effort = level;
        this.output.push({ type: 'run', effort: level });
      },
    });
    this.query = query({
      prompt: this.input,
      options: {
        ...options,
        ...this.reported(harness.hooks, opts, options.env),
        ...conversationOptions(start, opts),
      },
    });
    void this.pump();
    if (!catalogue.known) void this.readModels(catalogue);
  }

  private reported(hooks: ClaudeCodeHooks, opts: StartOpts, env: Options['env']): Partial<Options> {
    const mark = randomUUID();
    const spawner = spawnReporting((pid) =>
      hooks.processStarted?.(opts.agent?.session ?? this.id, opts.agent?.id, pid, mark),
    );
    this.explain = spawner.explain;
    this.exited = spawner.exited;
    return {
      ...(hooks.processStarted ? { env: { ...env, [PROCESS_MARK]: mark } } : {}),
      spawnClaudeCodeProcess: spawner.spawn,
    };
  }

  private async readModels(catalogue: ModelCatalogue): Promise<void> {
    const rows = await readInTime(() => this.query.supportedModels(), CATALOGUE_TIMEOUT_MS);
    if (rows) catalogue.keep(rows);
  }

  private ask(
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    details: AskDetails,
  ): Promise<PermissionResult> {
    const id = randomUUID();
    const reason = details.decisionReason;
    const grants = sessionGrants(tool, details);
    const question = tool === 'AskUserQuestion' ? questionOf(input) : null;
    return new Promise((resolve) => {
      this.pending.set(id, {
        input,
        suggestions: grants ? (details.suggestions ?? []) : [],
        resolve,
      });
      signal.addEventListener('abort', () => {
        if (!this.pending.delete(id)) return;
        resolve({ behavior: 'deny', message: 'Interrupted' });
        this.output.push({ type: 'permission-cancelled', id });
      });
      this.output.push({ type: 'activity', activity: 'waiting' });
      this.output.push({
        type: 'permission',
        id,
        tool,
        ...describeTool(tool, input),
        raw: input,
        toolCallId: details.toolUseID,
        ...(question ? { question } : {}),
        cause: causeOf(tool, details),
        ...(grants ? { sessionGrants: grants } : {}),
        ...(reason ? { reason } : {}),
      });
    });
  }

  resolvePermission(
    id: string,
    allow: boolean,
    reason?: string,
    answers?: Record<string, string | string[]>,
    scope?: 'once' | 'session',
  ): boolean {
    const pending = this.pending.get(id);
    if (!pending) return false;
    this.pending.delete(id);
    this.output.push({ type: 'activity', activity: 'working' });
    pending.resolve(
      permissionResult(
        pending.input,
        allow,
        reason,
        answers && answersByText(pending.input, answers),
        scope === 'session' ? pending.suggestions : undefined,
      ),
    );
    return true;
  }

  private async pump(): Promise<void> {
    try {
      for await (const message of this.query) {
        if (this.resolveRef && 'session_id' in message && message.session_id) {
          this.resolveRef(message.session_id);
          this.resolveRef = undefined;
        }
        if (message.type === 'assistant' && !message.parent_tool_use_id) {
          this.answered ||= !isSynthetic(message);
          const { usage } = message.message;
          this.turnUsage.set(
            message.message.id ?? message.uuid,
            usage.input_tokens + usage.output_tokens,
          );
        }
        // Before turn-end: the server may close a finished agent's runner on it.
        if (message.type === 'result') {
          this.turnUsage.clear();
          await this.readContext();
        }
        if (message.type === 'system' && message.subtype === 'init') {
          this.terminalCommands = new Set(message.terminal_slash_commands);
        }
        for (const uuid of readIds(message)) {
          const id = this.unread.get(uuid);
          if (id === undefined) continue;
          this.unread.delete(uuid);
          this.output.push({ type: 'activity', activity: 'working' });
          this.output.push({ type: 'delivered', id });
        }
        for (const event of this.translate(message)) {
          if (event.type === 'error' && this.interrupted) continue;
          if (event.type === 'turn-end' && this.interrupted) {
            this.interrupted = false;
            this.output.push({ type: 'turn-end', reason: 'interrupted' });
          } else this.output.push(event);
        }
        if (message.type === 'system' && message.subtype === 'compact_boundary') {
          await this.readContext();
        }
      }
    } catch (error) {
      const { message } = error as Error;
      this.output.push({ type: 'error', message: (await this.explain?.(message)) ?? message });
      this.output.push({ type: 'turn-end', reason: 'failed' });
    } finally {
      this.output.close();
    }
  }

  private async readContext(): Promise<void> {
    const gauge = await this.gauge();
    if (gauge) this.output.push({ type: 'context', ...gauge });
  }

  private async gauge(): Promise<ContextGauge | undefined> {
    const usage = await readInTime(() => this.query.getContextUsage({ detail: 'summary' }));
    if (!usage) return undefined;
    const gauge = gaugeOf(usage);
    return this.answered ? gauge : { tokens: gauge.tokens, autoCompact: gauge.autoCompact };
  }

  async commands(): Promise<HarnessCommand[] | undefined> {
    const commands = await readInTime(() => this.query.supportedCommands());
    return commands && clientCommands(commands, this.terminalCommands);
  }

  async readUsage(): Promise<LiveUsage> {
    const context = await this.gauge();
    let turnTokens = 0;
    for (const tokens of this.turnUsage.values()) turnTokens += tokens;
    return { ...(context ? { context } : {}), turnTokens };
  }

  send(input: RunnerInput): Promise<void> {
    return this.push(input);
  }

  // Claude Code reads it after the running tool's result, without cutting the call.
  async steer(input: RunnerInput): Promise<'delivered'> {
    await this.push(input, 'next');
    return 'delivered';
  }

  private push(input: RunnerInput, priority?: 'next'): Promise<void> {
    const content = messageContent(input);
    this.output.push({ type: 'activity', activity: 'working' });
    const uuid = input.id && wireUuid(input.id, this.takenBack.get(input.id) ?? 0);
    if (uuid) this.unread.set(uuid, input.id!);
    this.input.push({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      ...(uuid ? { uuid: uuid as UUID } : {}),
      ...(priority ? { priority } : {}),
    });
    return Promise.resolve();
  }

  async withdraw(id: string): Promise<boolean> {
    const uuid = [...this.unread].find(([, held]) => held === id)?.[0];
    if (uuid === undefined) return false;
    // The SDK has it without typing it.
    const query = this.query as Query & { cancelAsyncMessage(id: string): Promise<boolean> };
    if (!(await query.cancelAsyncMessage(uuid))) return false;
    if (!this.unread.delete(uuid)) return false;
    this.takenBack.set(id, (this.takenBack.get(id) ?? 0) + 1);
    return true;
  }

  async interrupt(): Promise<void> {
    this.interrupted = true;
    for (const [id, { resolve }] of this.pending) {
      this.pending.delete(id);
      resolve({ behavior: 'deny', message: 'Interrupted', interrupt: true });
      this.output.push({ type: 'permission-cancelled', id });
    }
    await this.query.interrupt();
  }

  async setEffort(effort: Effort): Promise<void> {
    await this.query.applyFlagSettings({ effortLevel: effort });
  }

  async compact(focus?: string): Promise<void> {
    await this.send({ text: focus ? `/compact ${focus}` : '/compact' });
  }

  close(): Promise<void> {
    for (const [id, { resolve }] of this.pending) {
      this.pending.delete(id);
      resolve({ behavior: 'deny', message: 'Closed' });
      this.output.push({ type: 'permission-cancelled', id });
    }
    this.input.close();
    this.query.close();
    return this.exited();
  }

  events(): AsyncIterable<RunnerEvent> {
    return this.output;
  }
}

// A query that is sent nothing: it costs a process and no tokens.
async function readModels(harness: ClaudeCodeHarnessOptions): Promise<SdkModel[]> {
  const input = new AsyncQueue<SDKUserMessage>();
  const cwd = tmpdir();
  const probe = query({
    prompt: input,
    options: {
      pathToClaudeCodeExecutable: harness.path,
      cwd,
      persistSession: false,
      settingSources: ['user'],
      settings: { enabledPlugins: rucherPluginsOff(harness.env, [cwd]) },
      env: withoutSessionEnv(harness.env),
    },
  });
  try {
    const rows = await readInTime(() => probe.supportedModels(), CATALOGUE_TIMEOUT_MS);
    if (!rows?.length) throw new Error("Claude Code did not list the account's models");
    return rows;
  } finally {
    input.close();
    probe.close();
  }
}

export function claudeCodeHarness(given: ClaudeCodeHarnessOptions): Harness {
  const writeFence = given.writeFence ?? sandboxAvailable();
  const options = { ...given, writeFence };
  const catalogue = new ModelCatalogue();
  const runner = (opts: StartOpts, start: Start) =>
    new ClaudeCodeRunner(options, opts, start, catalogue);
  return {
    id: 'claude-code',
    capabilities: {
      ...CAPABILITIES,
      writeFence,
      effort: (model) => catalogue.efforts(model),
    },
    clearCommands: CLEAR_COMMANDS,
    givesSessionState: true,
    lastImage: (id, cwd) => {
      const path = transcriptPath(id, cwd);
      return path === undefined ? 0 : lastImageNumber(path);
    },
    models: () => catalogue.read(() => readModels(options)),
    start: (opts) => runner(opts, { kind: 'start' }),
    resume: (id, opts) => runner(opts, { kind: 'resume', id }),
    fork: (parent, opts) => runner(opts, { kind: 'fork', parent }),
  };
}

function transcriptPath(session: string, cwd: string): string | undefined {
  const named = join(claudeProjectFolder(cwd), `${session}.jsonl`);
  if (existsSync(named)) return named;
  const projects = projectsDirectory(process.env);
  if (!existsSync(projects)) return undefined;
  for (const project of readdirSync(projects)) {
    const path = join(projects, project, `${session}.jsonl`);
    if (existsSync(path)) return path;
  }
  return undefined;
}

const conversations = new ConversationCache();

export async function claudeHistory(
  session: string,
  cwd: string,
  query: HistoryQuery,
): Promise<HistoryPage> {
  const entries = await conversations.entries(transcriptPath(session, cwd), async () =>
    (await getSessionMessages(session, { dir: cwd }))
      .filter((message) => message.parent_tool_use_id === null)
      .map((message) => message as HistoryRecord),
  );
  return pageOf(entries, query);
}
