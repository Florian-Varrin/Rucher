// Stands for @cursor/sdk in the worker: it plays a script and notes what it was asked. No network.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

export interface FakeRun {
  // Updates given to onDelta; `$steer` waits for a steer, `$cancel` for a cancel, `$kill` kills
  // the process.
  steps?: Record<string, unknown>[];
  status?: 'finished' | 'error' | 'cancelled';
  error?: { message: string; code?: string };
}

export interface FakeScript {
  models?: unknown[];
  status?: string;
  runs?: FakeRun[];
  resumeTurn?: FakeRun | null;
  summary?: 'completed' | 'error';
  steer?: string;
  // A steer is refused until the turn has given an update.
  steerLate?: boolean;
  resumeTurnError?: string;
  // Each send leaves a command running, and closing the agent never ends.
  hang?: boolean;
}

const script = JSON.parse(readFileSync(process.env.FAKE_GROK!, 'utf8')) as FakeScript;

function note(call: string, given?: unknown): void {
  appendFileSync(process.env.FAKE_GROK_LOG!, `${JSON.stringify({ call, given })}\n`);
}

class AuthenticationError extends Error {
  readonly status = 401;
}

function checkKey(): void {
  if (process.env.CURSOR_API_KEY === 'wrong') {
    throw new AuthenticationError('Invalid User API Key of someone@example.com');
  }
}

type Delta = (args: { update: unknown }) => void;

function play(planned: FakeRun, onDelta?: Delta, streamed: unknown[] = []) {
  let release: (() => void) | undefined;
  let steered: (() => void) | undefined;
  let cancelled = false;
  let taken = false;
  let over = false;
  let moved = false;
  const done = (async () => {
    for (const step of planned.steps ?? []) {
      await new Promise((resolve) => setImmediate(resolve));
      if (cancelled) break;
      if (step.type === '$kill') {
        // What was posted is given time to leave.
        await new Promise((resolve) => setTimeout(resolve, 50));
        process.kill(process.pid, 'SIGKILL');
        await new Promise(() => {});
      } else if (step.type === '$cancel') {
        await new Promise<void>((resolve) => (release = resolve));
      } else if (step.type === '$steer') {
        if (!taken) await new Promise<void>((resolve) => (steered = resolve));
      } else {
        moved = true;
        onDelta?.({ update: step });
      }
    }
    return {
      status: cancelled ? 'cancelled' : (planned.status ?? 'finished'),
      ...(planned.error ? { error: planned.error } : {}),
    };
  })();
  void done.then(() => (over = true));
  return {
    get status() {
      return over ? 'finished' : 'running';
    },
    wait: () => done,
    async *stream() {
      yield* streamed;
    },
    async cancel() {
      note('cancel');
      cancelled = true;
      release?.();
      steered?.();
    },
    async steer(text: string) {
      note('steer', text);
      const late = script.steerLate && !moved;
      const outcome = late ? 'revert_to_followup' : (script.steer ?? 'complete_delivered');
      if (outcome === 'complete_delivered') {
        onDelta?.({ update: { type: 'user-message-appended', userMessage: { text } } });
      }
      if (!late) {
        taken = true;
        steered?.();
      }
      return outcome;
    },
  };
}

let sent = 0;

function agent(agentId: string) {
  return {
    agentId,
    async send(message: unknown, options: { onDelta?: Delta; model?: unknown }) {
      note('send', { message, model: options.model });
      checkKey();
      if (script.hang) {
        const command = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
        command.unref();
        note('background', command.pid);
      }
      return play(script.runs?.[sent++] ?? {}, options.onDelta);
    },
    async resumeTurn(options: { onDelta?: Delta }) {
      note('resumeTurn');
      if (script.resumeTurnError) {
        throw Object.assign(new Error('saved nothing of its turn'), {
          code: script.resumeTurnError,
        });
      }
      if (!script.resumeTurn) throw new Error('no turn to resume');
      return play(script.resumeTurn, options.onDelta);
    },
    async summarize() {
      note('summarize');
      const statuses = ['running', script.summary ?? 'completed'];
      return play(
        {},
        undefined,
        statuses.map((status) => ({ type: 'summary', status })),
      );
    },
    async [Symbol.asyncDispose]() {
      note('dispose');
      if (script.hang) await new Promise(() => setInterval(() => {}, 1000));
    },
  };
}

export const Cursor = {
  auth: {
    async status() {
      note('status');
      return { status: script.status ?? 'logged-in', email: 'someone@example.com' };
    },
  },
  models: {
    async list() {
      note('list');
      checkKey();
      return script.models ?? [];
    },
  },
};

export const Agent = {
  async create(options: { agentId: string; local?: { onToolApproval?: unknown } }) {
    note('create', { ...options, env: seen() });
    return agent(options.agentId);
  },
  async resume(id: string, options: unknown) {
    note('resume', { id, options });
    return agent(id);
  },
};

function seen() {
  const { CURSOR_DATA_DIR, RUCHER_PROCESS_MARK, RUCHER_SESSION_ID } = process.env;
  return { CURSOR_DATA_DIR, RUCHER_PROCESS_MARK, RUCHER_SESSION_ID };
}

export class JsonlLocalAgentStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }
}
