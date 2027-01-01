// What the runner and the process holding the SDK say to each other.
import type { ToolApprovalRequest } from '@cursor/sdk';
import type { CatalogueItem } from './models.ts';

export interface AgentConfig {
  model?: string;
  effort?: string;
  autoReview: boolean;
  readOnly: boolean;
  cwd: string;
  dirs: string[];
  // Where the hook command reaches this process.
  hookSocket: string;
  sandbox: boolean;
  mcp: { url: string; token: string };
  store: string;
}

export interface Image {
  mediaType: string;
  data: string;
}

export interface Outgoing {
  text: string;
  images: Image[];
}

export interface Failure {
  kind: 'auth' | 'rate-limit' | 'logged-out' | 'missing' | 'other';
  message: string;
  // An 'other' failure that the same message may not meet again.
  passing?: true;
  // When the tokens are back, ISO.
  until?: string;
}

// An InteractionUpdate of the SDK, read loosely: a new one must not break anything.
export interface Update {
  type: string;
  text?: string;
  thinkingDurationMs?: number;
  callId?: string;
  toolCall?: { type?: string; args?: unknown; result?: unknown };
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  userMessage?: { text?: string };
  failed?: boolean;
}

// What a hook command sends of the call it holds.
export interface HookCall {
  event?: string;
  tool?: string;
  input?: unknown;
  cwd?: string;
  // The call's id in the stream, a shell's aside.
  id?: string;
  // The MCP server of the tool.
  server?: string;
}

// No `deny` lets the call through, with `input` in place of its own when given. `context` answers a
// call already made.
export interface HookVerdict {
  deny?: string;
  input?: unknown;
  context?: string;
}

export type ToWorker =
  // Answers a `hook`.
  | ({ type: 'verdict'; id: number } & HookVerdict)
  // Answers an `approve`.
  | { type: 'approval'; id: number; allow: boolean; reason?: string }
  // held: interrupted before Grok had them, they go ahead of the next message.
  | { type: 'open'; config: AgentConfig; agentId: string; resume: boolean; held: Outgoing[] }
  // cut: the conversation's last turn was left unfinished. lost: its prompt, for when Grok saved
  // nothing of it.
  | ({
      type: 'send';
      seq: number;
      effort?: string;
      cut: boolean;
      lost?: string;
    } & Outgoing)
  | { type: 'steer'; seq: number; text: string }
  | { type: 'compact'; seq: number }
  | { type: 'cancel'; seq: number }
  // Answered by `pong`, whatever the agent is doing.
  | { type: 'ping' }
  | { type: 'close' }
  | { type: 'probe' }
  | { type: 'login-status' }
  | { type: 'login' }
  | { type: 'login-cancel' };

export type FromWorker =
  | { type: 'hook'; id: number; call: HookCall }
  | { type: 'approve'; id: number; request: ToolApprovalRequest }
  | { type: 'approval-cancelled'; id: number }
  // The computer cannot run the sandbox: the agent goes on without it.
  | { type: 'unsandboxed' }
  | { type: 'opened'; agentId: string; model: string; effort?: string; window?: number }
  // The cut turn of this send goes on.
  | { type: 'taken-up'; seq: number }
  // The message of this send is with Grok.
  | { type: 'started'; seq: number }
  | { type: 'update'; update: Update }
  | { type: 'summary'; status: 'running' | 'completed' | 'error' }
  | {
      type: 'finished';
      seq: number;
      status: 'finished' | 'error' | 'cancelled';
      failure?: Failure;
    }
  | { type: 'pong' }
  | { type: 'steered'; seq: number; outcome: 'delivered' | 'requeue' }
  | { type: 'failed'; failure: Failure }
  | { type: 'probed'; models?: CatalogueItem[]; failure?: Failure }
  // Status of the account. The key never leaves the worker.
  | {
      type: 'login';
      state: 'out' | 'wait' | 'in' | 'expired' | 'env';
      variable: string | null;
      error: string | null;
    };
