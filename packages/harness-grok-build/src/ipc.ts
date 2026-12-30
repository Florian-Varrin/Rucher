// What the runner and the process holding the SDK say to each other.
import type { CatalogueItem } from './models.ts';

export interface AgentConfig {
  model?: string;
  effort?: string;
  autoReview: boolean;
  readOnly: boolean;
  cwd: string;
  dirs: string[];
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

export type ToWorker =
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
  | { type: 'close' }
  | { type: 'probe' };

export type FromWorker =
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
  | { type: 'steered'; seq: number; outcome: 'delivered' | 'requeue' }
  | { type: 'failed'; failure: Failure }
  | { type: 'probed'; models?: CatalogueItem[]; failure?: Failure };
