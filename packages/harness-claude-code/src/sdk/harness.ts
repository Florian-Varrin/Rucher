import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type CanUseTool,
  getSessionMessages,
  type HookCallback,
  type Options,
  type PermissionMode,
  type PermissionResult,
  query,
  type Query,
  type SDKControlGetContextUsageResponse,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  Access,
  Capabilities,
  ContextGauge,
  Effort,
  Harness,
  LiveUsage,
  ModelInfo,
  Runner,
  RunnerEvent,
  RunnerInput,
  StartOpts,
} from '@rucher/protocol';
import { AsyncQueue, withoutSessionEnv } from '@rucher/core';
import { claudeProjectFolder, projectsDirectory } from '../claude-code-store.ts';
import {
  type HistoryMessage,
  type HistoryRecord,
  historyEntry,
  textOf,
  transcriptRecord,
  withTranscriptEvents,
} from './history.ts';

export type { HistoryMessage };

// Claude Code's native subagents: a server-launched agent's work is the server's to split.
export const SUBAGENT_TOOLS = ['Agent', 'Task'];

// session is the Carnet session; agent is absent for its main.
export interface ClaudeCodeHooks {
  // Undefined lets the call through to Claude Code's own rules; an ask goes to canUseTool whatever
  // those rules allow.
  preToolUse(call: {
    session: string;
    agent?: number;
    tool: string;
    input: unknown;
    cwd: string;
    roots: string[];
    access: Access;
  }): { decision: 'deny' | 'ask'; reason: string } | undefined;
  // Context the model reads with the tool's result, within the same turn.
  postToolUse(session: string, agent: number | undefined): string | undefined;
  // Context after a compaction or a clear, as the interactive SessionStart hook gives it.
  sessionStart(session: string, source: string, agent: number | undefined): string | undefined;
}

export interface ClaudeCodeHarnessOptions {
  // The user's own claude binary.
  path: string;
  env: NodeJS.ProcessEnv;
  hooks: ClaudeCodeHooks;
}

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const CAPABILITIES: Capabilities = {
  fork: true,
  resume: true,
  steer: true,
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
  reasoning: true,
  setCompactAt: true,
  effort: () => EFFORTS,
};

const CONTEXT_TIMEOUT_MS = 2000;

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

const PERMISSION_MODES: Record<Access, PermissionMode> = {
  'read-only': 'default',
  worktree: 'acceptEdits',
  main: 'default',
};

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

function decide(decision: 'deny' | 'ask', reason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: decision,
      permissionDecisionReason: reason,
    },
  };
}

export function sessionOptions(
  harness: ClaudeCodeHarnessOptions,
  opts: StartOpts,
  runner: { canUseTool: CanUseTool; session: string },
): Options {
  const session = opts.agent?.session ?? runner.session;
  const agent = opts.agent?.id;
  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    if (SUBAGENT_TOOLS.includes(input.tool_name)) {
      return decide('deny', 'Subagents are not available here: the Rucher server runs the agents');
    }
    const verdict = harness.hooks.preToolUse({
      session,
      ...(agent === undefined ? {} : { agent }),
      tool: input.tool_name,
      input: input.tool_input,
      cwd: input.cwd,
      roots: opts.roots,
      access: opts.access,
    });
    return verdict === undefined ? {} : decide(verdict.decision, verdict.reason);
  };
  const sessionStart: HookCallback = async (input) => {
    if (input.hook_event_name !== 'SessionStart') return {};
    const context = harness.hooks.sessionStart(session, input.source, agent);
    return context
      ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }
      : {};
  };
  const postToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse') return {};
    const context = harness.hooks.postToolUse(session, agent);
    return context
      ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: context } }
      : {};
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
      ...(opts.compactAt ? { autoCompactWindow: opts.compactAt } : {}),
    },
    settingsDelivery: 'initialize',
    // Omitted, the SDK may pick auto, which skips the asks clients answer.
    permissionMode: PERMISSION_MODES[opts.access],
    canUseTool: runner.canUseTool,
    disallowedTools: SUBAGENT_TOOLS,
    hooks: {
      PreToolUse: [{ hooks: [preToolUse] }],
      PostToolUse: [{ hooks: [postToolUse] }],
      SessionStart: [{ hooks: [sessionStart] }],
    },
    mcpServers: {
      rucher: {
        type: 'http',
        url: opts.mcp.url,
        headers: { Authorization: `Bearer ${opts.mcp.token}` },
      },
    },
    includePartialMessages: true,
    env: {
      ...withoutSessionEnv(harness.env),
      ...opts.env,
      // Repos are added directories: without it Claude Code skips their CLAUDE.md.
      CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
    },
  };
}

// SDK messages to runner events. Deltas and messages carry the API message id from message_start,
// so a client joins the streamed text to the message it becomes. A thinking block is timed on the
// stream, since the assistant message that carries it has no duration.
export function createTranslator(
  now: () => number = Date.now,
): (message: SDKMessage) => RunnerEvent[] {
  const tools = new Map<string, string>();
  const thoughts: number[] = [];
  let thinkingSince: number | undefined;
  let streaming: string | undefined;
  return (message) => {
    switch (message.type) {
      case 'stream_event': {
        if (message.parent_tool_use_id) return [];
        const event = message.event;
        if (event.type === 'message_start') streaming = event.message.id;
        if (event.type === 'content_block_start' && event.content_block.type === 'thinking') {
          thinkingSince = now();
        }
        if (event.type === 'content_block_stop' && thinkingSince !== undefined) {
          thoughts.push(now() - thinkingSince);
          thinkingSince = undefined;
        }
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          return [{ type: 'delta', messageId: streaming ?? message.uuid, text: event.delta.text }];
        }
        return [];
      }
      case 'assistant': {
        if (message.parent_tool_use_id) return [];
        const messageId = message.message.id ?? message.uuid;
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
          tools.set(block.id, block.name);
          events.push({
            type: 'tool',
            id: block.id,
            name: block.name,
            input: block.input,
            status: 'started',
          });
        }
        const text = textOf(message.message.content);
        if (text) events.push({ type: 'message', messageId, role: 'assistant', text });
        return events;
      }
      case 'user': {
        if (message.parent_tool_use_id) return [];
        const content = message.message.content;
        if (!Array.isArray(content)) return [];
        const events: RunnerEvent[] = [];
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          events.push({
            type: 'tool',
            id: block.tool_use_id,
            name: tools.get(block.tool_use_id) ?? '',
            input: null,
            status: block.is_error ? 'failed' : 'done',
            output: block.content,
          });
          tools.delete(block.tool_use_id);
        }
        return events;
      }
      case 'system':
        if (message.subtype === 'init') return [{ type: 'run', model: message.model }];
        return message.subtype === 'compact_boundary'
          ? [
              {
                type: 'compacted',
                trigger: message.compact_metadata.trigger,
                preTokens: message.compact_metadata.pre_tokens,
              },
            ]
          : [];
      case 'result':
        streaming = undefined;
        thinkingSince = undefined;
        thoughts.length = 0;
        return [
          {
            type: 'usage',
            inputTokens: message.usage.input_tokens,
            outputTokens: message.usage.output_tokens,
            cacheReadTokens: message.usage.cache_read_input_tokens,
            costUsd: message.total_cost_usd,
          },
          {
            type: 'turn-end',
            reason: message.subtype === 'success' && !message.is_error ? 'done' : 'failed',
          },
        ];
      default:
        return [];
    }
  };
}

// AskUserQuestion reads its answers from the input the permission hands back.
export function permissionResult(
  input: Record<string, unknown>,
  allow: boolean,
  reason?: string,
  answers?: Record<string, string>,
): PermissionResult {
  if (!allow) return { behavior: 'deny', message: reason ?? 'Denied from a Rucher client' };
  return answers
    ? { behavior: 'allow', updatedInput: { ...input, answers } }
    : { behavior: 'allow' };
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
    { input: Record<string, unknown>; resolve: (result: PermissionResult) => void }
  >();
  private readonly translate = createTranslator();
  private readonly query: Query;
  private resolveRef: ((id: string) => void) | undefined;
  // The SDK reports an interrupted turn as an error result.
  private interrupted = false;
  // The turn's API calls by message id: a message comes once per content block.
  private readonly turnUsage = new Map<string, number>();

  constructor(harness: ClaudeCodeHarnessOptions, opts: StartOpts, start: Start) {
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
      canUseTool: (tool, input, { signal, decisionReason }) =>
        this.ask(tool, input, signal, decisionReason),
    });
    this.query = query({
      prompt: this.input,
      options: { ...options, ...conversationOptions(start, opts) },
    });
    void this.pump();
  }

  private ask(
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    reason: string | undefined,
  ): Promise<PermissionResult> {
    const id = randomUUID();
    return new Promise((resolve) => {
      this.pending.set(id, { input, resolve });
      signal.addEventListener('abort', () => {
        if (!this.pending.delete(id)) return;
        resolve({ behavior: 'deny', message: 'Interrupted' });
        this.output.push({ type: 'permission-cancelled', id });
      });
      this.output.push({ type: 'activity', activity: 'waiting' });
      this.output.push({ type: 'permission', id, tool, input, ...(reason ? { reason } : {}) });
    });
  }

  resolvePermission(
    id: string,
    allow: boolean,
    reason?: string,
    answers?: Record<string, string>,
  ): boolean {
    const pending = this.pending.get(id);
    if (!pending) return false;
    this.pending.delete(id);
    this.output.push({ type: 'activity', activity: 'working' });
    pending.resolve(permissionResult(pending.input, allow, reason, answers));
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
        for (const event of this.translate(message)) {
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
      this.output.push({ type: 'error', message: (error as Error).message });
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
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, CONTEXT_TIMEOUT_MS, undefined);
    });
    try {
      const usage = await Promise.race([
        this.query.getContextUsage({ detail: 'summary' }),
        timeout,
      ]);
      return usage && gaugeOf(usage);
    } catch {
      // The gauge is informative: a failed read leaves the last one in place.
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async readUsage(): Promise<LiveUsage> {
    const context = await this.gauge();
    let turnTokens = 0;
    for (const tokens of this.turnUsage.values()) turnTokens += tokens;
    return { ...(context ? { context } : {}), turnTokens };
  }

  send(input: RunnerInput): Promise<void> {
    const content = input.images?.length
      ? [
          ...input.images.map((image) => ({
            type: 'image' as const,
            source: {
              type: 'base64' as const,
              media_type: image.mediaType as 'image/png',
              data: image.data,
            },
          })),
          { type: 'text' as const, text: input.text },
        ]
      : input.text;
    this.output.push({ type: 'activity', activity: 'working' });
    this.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null });
    return Promise.resolve();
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
    return Promise.resolve();
  }

  events(): AsyncIterable<RunnerEvent> {
    return this.output;
  }
}

export function claudeCodeHarness(options: ClaudeCodeHarnessOptions): Harness {
  return {
    id: 'claude-code',
    capabilities: CAPABILITIES,
    models: (): Promise<ModelInfo[]> =>
      Promise.resolve([{ id: 'opus' }, { id: 'sonnet' }, { id: 'haiku' }]),
    start: (opts) => new ClaudeCodeRunner(options, opts, { kind: 'start' }),
    resume: (id, opts) => new ClaudeCodeRunner(options, opts, { kind: 'resume', id }),
    fork: (parent, opts) => new ClaudeCodeRunner(options, opts, { kind: 'fork', parent }),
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

const DROPPED_ROW = /"isMeta":\s*true|"kind":\s*"peer"/;

// Undefined when no row is of a kind the SDK drops, so there is nothing to merge.
async function readTranscript(path: string): Promise<HistoryRecord[] | undefined> {
  const text = await readFile(path, 'utf8');
  if (!DROPPED_ROW.test(text)) return undefined;
  return text.split('\n').flatMap((line) => {
    try {
      return transcriptRecord(JSON.parse(line) as unknown) ?? [];
    } catch {
      return [];
    }
  });
}

export async function claudeHistory(
  session: string,
  cwd: string,
  limit: number,
): Promise<HistoryMessage[]> {
  const messages = (await getSessionMessages(session, { dir: cwd })).filter(
    (message) => message.parent_tool_use_id === null,
  );
  const path = transcriptPath(session, cwd);
  const transcript = path ? await readTranscript(path) : undefined;
  const records = transcript
    ? withTranscriptEvents(messages as HistoryRecord[], transcript)
    : (messages as HistoryRecord[]);
  return records.flatMap((message) => historyEntry(message) ?? []).slice(-limit);
}
