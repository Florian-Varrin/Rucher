// Types only: the adapters live in the server.
import type { Ref } from './model/reserved.ts';

export type HarnessId = 'claude-code' | 'cursor';

export interface ModelInfo {
  id: string;
  label?: string;
  contextWindow?: number;
  default?: boolean;
}

export interface Capabilities {
  fork: boolean;
  resume: boolean;
  steer: boolean;
  permission: 'callback' | 'hook';
  multiRoot: boolean;
  writeFence: boolean;
  subagents: boolean;
  images: boolean;
  cost: boolean;
}

export type Access = 'read-only' | 'worktree' | 'main';

// The server joins the attachments itself, so the main never copies them.
export interface Brief {
  mission: string;
  attachments: Ref[];
}

export interface StartOpts {
  cwd: string;
  dirs: string[];
  model: string;
  systemAppend: string;
  brief?: Brief;
  mcp: { carnet: { sessionId: string; agentId: string } };
  access: Access;
}

export interface Harness {
  id: HarnessId;
  capabilities: Capabilities;
  models(): Promise<ModelInfo[]>;
  start(opts: StartOpts): Runner;
  resume(id: string, opts: StartOpts): Runner;
  fork?(parentId: string, opts: StartOpts): Runner;
  contextSize?(id: string): Promise<number>;
}

export interface RunnerInput {
  text: string;
  images?: { mediaType: string; data: string }[];
}

export interface Runner {
  readonly id: string;
  send(input: RunnerInput): Promise<void>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
  events(): AsyncIterable<RunnerEvent>;
}

export type RunnerEvent =
  | { type: 'delta'; messageId: string; text: string }
  | { type: 'message'; messageId: string; role: 'assistant' | 'user'; text: string }
  | {
      type: 'tool';
      id: string;
      name: string;
      input: unknown;
      status: 'started' | 'done' | 'failed';
      output?: unknown;
    }
  | { type: 'permission'; id: string; tool: string; input: unknown }
  | {
      type: 'usage';
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens?: number;
      costUsd?: number;
    }
  | { type: 'activity'; activity: 'working' | 'waiting' }
  | { type: 'error'; message: string }
  | { type: 'end'; reason: 'done' | 'interrupted' | 'failed' };
