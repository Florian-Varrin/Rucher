// Stands for @cursor/sdk in the worker: it plays a script and notes what it was asked. No network.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { proof } from '../src/proof.ts';

export interface FakeRun {
  // Updates given to onDelta; `$steer` waits for a steer, `$cancel` for a cancel, `$sleep` a while, `$kill` kills
  // the process. `$hook` runs the start folder's hook on its `payload`, `$ask` asks the approval
  // handler about its `request`; `$damage` deletes the hooks file. `$hang` never ends, whatever is asked;
  // `$block` blocks the whole process.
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
  // summarize() throws this; with a sandbox still on, the sandbox refusal.
  summaryError?: string;
  summaryNoSandbox?: boolean;
  steer?: string;
  noSandbox?: boolean;
  // An earlier process left a run active.
  staleRun?: boolean;
  // The first send throws this, before Grok has the message; every send with sendErrorStays.
  sendError?: string;
  sendErrorStays?: boolean;
  // A steer is refused until the turn has given an update.
  steerLate?: boolean;
  resumeTurnError?: string;
  // Each send leaves a command running, and closing the agent never ends.
  hang?: boolean;
  // Each send leaves a command running.
  background?: boolean;
  // Browser login: hang until cancel or `${FAKE_GROK}.done` appears; fail throws.
  login?: 'ok' | 'hang' | 'fail';
}

const LOGIN_KEY = 'grok_0123456789abcdefLOGIN';

function saveScript(next: FakeScript): void {
  writeFileSync(process.env.FAKE_GROK!, JSON.stringify(next));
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

function checkSandbox(local: { sandboxOptions?: unknown } | undefined): void {
  if (script.noSandbox && local?.sandboxOptions) {
    throw new Error('sandboxing is not supported in this environment');
  }
}

type Delta = (args: { update: unknown }) => void;

interface Local {
  cwd?: string;
  sandboxOptions?: unknown;
  onToolApproval?: (request: any, context: { signal: AbortSignal }) => Promise<unknown>;
}

interface HookEntry {
  command: string;
  failClosed: boolean;
  timeout: number;
}

// The SDK takes the git root around the start folder as the project, whose hooks it reads.
function project(cwd: string): string {
  try {
    const quiet: ['ignore', 'pipe', 'ignore'] = ['ignore', 'pipe', 'ignore'];
    const options = { cwd, encoding: 'utf8' as const, stdio: quiet };
    return execFileSync('git', ['rev-parse', '--show-toplevel'], options).trim();
  } catch {
    return cwd;
  }
}

// As the SDK runs a hook: with failClosed, anything but a readable answer refuses.
function hook(local: Local, payload: Record<string, unknown>): Promise<unknown> {
  const file = join(project(local.cwd!), '.cursor', 'hooks.json');
  if (!existsSync(file)) return Promise.resolve({ permission: 'allow' });
  const { hooks } = JSON.parse(readFileSync(file, 'utf8')) as {
    hooks: Record<string, HookEntry[]>;
  };
  const event = String(payload.hook_event_name);
  const entry = hooks[event]![0]!;
  const refused = { permission: 'deny', user_message: `${event} blocked: hook failed` };
  return new Promise((resolve) => {
    const child = execFile(
      '/bin/sh',
      ['-c', entry.command],
      { timeout: entry.timeout * 1000 },
      (error, stdout) => {
        try {
          if (error) throw error;
          resolve(JSON.parse(stdout));
        } catch {
          resolve(entry.failClosed ? refused : { permission: 'allow' });
        }
      },
    );
    child.stdin!.end(JSON.stringify({ ...payload, user_email: 'someone@example.com' }));
  });
}

function play(
  planned: FakeRun,
  onDelta?: Delta,
  streamed: unknown[] = [],
  local: Local = {},
  prompt?: string,
) {
  let release: (() => void) | undefined;
  let steered: (() => void) | undefined;
  let cancelled = false;
  let taken = false;
  let over = false;
  let moved = false;
  // What the turn has not saved yet, lost if it is cut.
  let unsaved: { text: string; kept: (type: string) => boolean }[] = [];
  const save = (which: (one: (typeof unsaved)[number]) => boolean) => {
    const saved = unsaved.filter(which);
    unsaved = unsaved.filter((one) => !saved.includes(one));
    for (const { text } of saved) note('saved', text);
  };
  const take = (text: string) => unsaved.push({ text, kept: proof() });
  if (prompt !== undefined) take(prompt);
  const done = (async () => {
    for (const step of planned.steps ?? []) {
      await new Promise((resolve) => setImmediate(resolve));
      if (cancelled) break;
      if (step.type === '$kill') {
        // What was posted is given time to leave.
        await new Promise((resolve) => setTimeout(resolve, 50));
        process.kill(process.pid, 'SIGKILL');
        await new Promise(() => {});
      } else if (step.type === '$sleep') {
        await new Promise((resolve) => setTimeout(resolve, 500));
      } else if (step.type === '$hang') {
        await new Promise(() => {});
      } else if (step.type === '$block') {
        await new Promise((resolve) => setTimeout(resolve, 50));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      } else if (step.type === '$cancel') {
        await new Promise<void>((resolve) => (release = resolve));
      } else if (step.type === '$hook') {
        note('hook', await hook(local, step.payload as Record<string, unknown>));
      } else if (step.type === '$ask') {
        const aborter = new AbortController();
        release = () => aborter.abort();
        note('ask', await local.onToolApproval!(step.request, { signal: aborter.signal }));
      } else if (step.type === '$steer') {
        if (!taken) await new Promise<void>((resolve) => (steered = resolve));
      } else {
        moved = true;
        onDelta?.({ update: step });
        save((one) => one.kept(String(step.type)));
      }
    }
    if (!cancelled && (planned.status ?? 'finished') === 'finished') save(() => true);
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
      // Read by the model, answered after the turn's end.
      if (outcome === 'late') {
        taken = true;
        take(text);
        steered?.();
        await done;
        save(() => true);
        await new Promise((resolve) => setTimeout(resolve, 50));
        onDelta?.({ update: { type: 'user-message-appended', userMessage: { text } } });
        return 'complete_delivered';
      }
      // Never answered.
      if (outcome === 'never') return new Promise<string>(() => {});
      // Taken, the model not there yet.
      if (outcome === 'unread') return 'complete_delivered';
      if (outcome === 'complete_delivered') {
        take(text);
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

let refused = false;

function agent(agentId: string, local?: Local) {
  return {
    agentId,
    async send(
      message: unknown,
      options: { onDelta?: Delta; model?: unknown; local?: { force?: boolean } },
    ) {
      note('send', { message, model: options.model });
      checkKey();
      if (script.staleRun && !options.local?.force) {
        throw Object.assign(new Error('already has active run'), { code: 'agent_busy' });
      }
      if (script.sendError && (script.sendErrorStays || !refused)) {
        refused = true;
        throw new Error(script.sendError);
      }
      if (script.hang || script.background) {
        const command = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
        command.unref();
        note('background', command.pid);
      }
      const prompt = typeof message === 'string' ? message : (message as { text: string }).text;
      return play(script.runs?.[sent++] ?? {}, options.onDelta, [], local, prompt);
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
      if (script.summaryNoSandbox && local?.sandboxOptions) {
        throw new Error('sandboxing is not supported in this environment');
      }
      if (script.summaryError) throw new Error(script.summaryError);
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
      const status = script.status ?? 'logged-in';
      return {
        status: status === 'logged-in' ? 'logged-in' : 'logged-out',
        email: 'someone@example.com',
      };
    },
    async login(options?: { signal?: AbortSignal }) {
      note('login');
      if (options?.signal?.aborted) throw new AuthenticationError('login aborted');
      if (script.login === 'fail') {
        throw new AuthenticationError(`browser login failed ${LOGIN_KEY} of someone@example.com`);
      }
      if (script.login === 'hang') {
        await new Promise<void>((resolve, reject) => {
          const stop = () => {
            clearInterval(poll);
            reject(new AuthenticationError('login aborted'));
          };
          const poll = setInterval(() => {
            if (options?.signal?.aborted) return stop();
            if (existsSync(`${process.env.FAKE_GROK}.done`)) {
              clearInterval(poll);
              resolve();
            }
          }, 20);
          options?.signal?.addEventListener('abort', stop);
        });
      }
      saveScript({ ...script, status: 'logged-in', login: 'ok' });
      return {
        apiKey: LOGIN_KEY,
        email: 'someone@example.com',
        apiKeyExpiresAtMs: Date.now() + 86_400_000,
      };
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
  async create(options: { agentId: string; local?: Local & { sandboxOptions?: unknown } }) {
    note('create', { ...options, env: seen() });
    checkSandbox(options.local);
    return agent(options.agentId, options.local);
  },
  async resume(id: string, options: { local?: Local & { sandboxOptions?: unknown } }) {
    note('resume', { id, options });
    checkSandbox(options.local);
    return agent(id, options.local);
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

export class FileCredentialStore {
  async load() {
    if (script.status === 'expired') {
      return {
        version: 1,
        backendUrl: 'https://example.test',
        apiKey: 'grok_expired_secret_key_xx',
        apiKeyExpiresAtMs: 1,
        createdAtMs: 1,
      };
    }
    if ((script.status ?? 'logged-in') === 'logged-in') {
      return {
        version: 1,
        backendUrl: 'https://example.test',
        apiKey: 'grok_stored_secret_key_xx',
        apiKeyExpiresAtMs: Date.now() + 86_400_000,
        createdAtMs: 1,
      };
    }
    return undefined;
  }
}
