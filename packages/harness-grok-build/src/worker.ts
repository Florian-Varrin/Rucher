// The process that holds the SDK: one per conversation, so what it prints, starts and breaks stays
// its own. No runtime import of a workspace package: node runs this file as it is.
import type {
  AgentOptions,
  Run,
  SDKAgent,
  SendOptions,
  ToolApprovalDecision,
  ToolApprovalRequest,
} from '@cursor/sdk';
import { createServer } from 'node:net';
import { failureOf, passes } from './failure.ts';
import type {
  AgentConfig,
  Failure,
  FromWorker,
  HookCall,
  HookVerdict,
  Outgoing,
  ToWorker,
  Update,
} from './ipc.ts';
import { type CatalogueItem, selectModel, type Selection } from './models.ts';
import { proof } from './proof.ts';
import { remembering } from './store.ts';

type Sdk = typeof import('@cursor/sdk');
type Send = Extract<ToWorker, { type: 'send' }>;
type Open = Extract<ToWorker, { type: 'open' }>;

interface Job {
  seq: number;
  cancelled: boolean;
}

const specifier = process.argv[2] ?? '@cursor/sdk';
const ENV_KEYS = [
  'GROK_BUILD_API_KEY',
  'CURSOR_API_KEY',
  'CURSOR_API_KEY_FILE',
  'CURSOR_SERVICE_ACCOUNT_KEY',
];
const BUSY_TRIES = 8;
const BUSY_WAIT_MS = 500;
// Shorter than what the runner waits before it kills.
const DISPOSE_MS = 4000;
// How long an ended run leaves a steer to be answered.
const STEER_ANSWER_MS = 1000;

let agent: SDKAgent | undefined;
let catalogue: CatalogueItem[] = [];
let config: AgentConfig;
let selection: Selection;
let current: Run | undefined;
// Those not answered yet.
const steers = new Set<Promise<void>>();
// What is asked and not done, the one under way first.
const jobs: Job[] = [];
let held: Outgoing[] = [];
// What the runner has yet to answer, by the number it was asked under.
const verdicts = new Map<number, (verdict: HookVerdict) => void>();
const approvals = new Map<number, (decision: ToolApprovalDecision) => void>();
let asked = 0;
let sandboxed = false;
// One run at a time: the SDK refuses a second one.
let chain: Promise<void> = Promise.resolve();
let loginAbort: AbortController | undefined;
let loginWas: 'out' | 'expired' | 'in' = 'out';

function post(message: FromWorker): void {
  if (process.connected) process.send!(message);
}

async function load(): Promise<Sdk> {
  try {
    return (await import(specifier)) as Sdk;
  } catch (error) {
    if ((error as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw Object.assign(new Error('@cursor/sdk is not installed'), { missing: true });
  }
}

function failure(error: unknown): Failure {
  const known = failureOf(error);
  return (error as { missing?: boolean }).missing ? { ...known, kind: 'missing' } : known;
}

async function probe(): Promise<void> {
  try {
    const sdk = await load();
    // The stored login says nothing of an environment key, which wins over it.
    if (!ENV_KEYS.some((name) => process.env[name])) {
      // Only the status is read: the rest names the account.
      const { status } = await sdk.Cursor.auth.status();
      if (status !== 'logged-in') {
        return post({ type: 'probed', failure: { kind: 'logged-out', message: 'logged out' } });
      }
    }
    post({ type: 'probed', models: (await sdk.Cursor.models.list()) as CatalogueItem[] });
  } catch (error) {
    post({ type: 'probed', failure: failure(error) });
  }
}

function envKey(): string | undefined {
  return ENV_KEYS.find((name) => process.env[name]);
}

function tellLogin(
  state: 'out' | 'wait' | 'in' | 'expired' | 'env',
  variable: string | null = null,
  error: string | null = null,
): void {
  post({ type: 'login', state, variable, error });
}

// status() reads expired as logged-out. The store still holds the expired record, key included:
// only the date is looked at, and nothing of it is posted.
async function storedExpired(sdk: Sdk): Promise<boolean> {
  try {
    const stored = await new sdk.FileCredentialStore().load();
    return !!stored?.apiKeyExpiresAtMs && stored.apiKeyExpiresAtMs <= Date.now();
  } catch {
    return false;
  }
}

async function loginStatus(): Promise<void> {
  try {
    const variable = envKey();
    if (variable) return tellLogin('env', variable);
    if (loginAbort) return tellLogin('wait');
    const sdk = await load();
    const { status } = await sdk.Cursor.auth.status();
    if (status === 'logged-in') return tellLogin('in');
    tellLogin((await storedExpired(sdk)) ? 'expired' : 'out');
  } catch (error) {
    const missing = failure(error).kind === 'missing';
    tellLogin('out', null, missing ? 'Grok Build is not installed' : 'Sign-in status failed');
  }
}

function canOpenBrowser(): boolean {
  return (
    !process.env.NO_OPEN_BROWSER &&
    !(process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY)
  );
}

async function login(): Promise<void> {
  const variable = envKey();
  if (variable) return tellLogin('env', variable);
  if (loginAbort) return tellLogin('wait');
  loginAbort = new AbortController();
  loginWas = 'out';
  try {
    const sdk = await load();
    if (loginAbort.signal.aborted) throw new Error('aborted');
    const { status } = await sdk.Cursor.auth.status();
    loginWas = status === 'logged-in' ? 'in' : (await storedExpired(sdk)) ? 'expired' : 'out';
    if (loginAbort.signal.aborted) throw new Error('aborted');
    tellLogin('wait');
    if (!canOpenBrowser()) {
      loginAbort = undefined;
      return tellLogin(loginWas, null, 'No browser could be opened');
    }
    // The result holds the minted key: nothing of it is kept or posted. The SDK opens the page.
    await sdk.Cursor.auth.login({ signal: loginAbort.signal, openBrowser: true });
    loginAbort = undefined;
    tellLogin('in');
  } catch {
    const cancelled = loginAbort?.signal.aborted;
    loginAbort = undefined;
    if (cancelled) return tellLogin(loginWas);
    tellLogin(loginWas, null, 'Sign-in failed');
  }
}

function loginCancel(): void {
  loginAbort?.abort();
}

function judge(call: HookCall): Promise<HookVerdict> {
  const id = ++asked;
  return new Promise((resolve) => {
    verdicts.set(id, resolve);
    post({ type: 'hook', id, call });
  });
}

// One line asked, one line answered. A call left unanswered is refused by the hook itself.
function listen(path: string): Promise<void> {
  const server = createServer((socket) => {
    let given = '';
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.on('data', (data) => {
      given += data;
      const end = given.indexOf('\n');
      if (end === -1) return;
      let call: HookCall;
      try {
        call = JSON.parse(given.slice(0, end)) as HookCall;
      } catch {
        return void socket.destroy();
      }
      void judge(call).then(({ deny, input, context }) => {
        const reply = deny === undefined ? { allow: true, input, context } : { deny };
        socket.end(`${JSON.stringify(reply)}\n`);
      });
    });
  });
  server.unref();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
}

function approve(request: ToolApprovalRequest, signal: AbortSignal): Promise<ToolApprovalDecision> {
  if (request.kind === 'mcp' && request.serverName === 'rucher') {
    return Promise.resolve({ kind: 'approved' });
  }
  // Auto-review decided: the agent reads why. A command is still shown to the guard, since one of
  // the SDK's shells runs no hook, and a file change may be in what the agent owns.
  if (config.autoReview && (request.kind === 'mcp' || request.kind === 'read')) {
    const reason = ('reason' in request && request.reason) || 'Refused by auto-review';
    return Promise.resolve({ kind: 'rejected', reason });
  }
  const id = ++asked;
  return new Promise((resolve) => {
    const aborted = () => {
      if (!approvals.delete(id)) return;
      post({ type: 'approval-cancelled', id });
      resolve({ kind: 'rejected', reason: 'Interrupted' });
    };
    approvals.set(id, (decision) => {
      signal.removeEventListener('abort', aborted);
      resolve(decision);
    });
    signal.addEventListener('abort', aborted);
    post({ type: 'approve', id, request });
  });
}

// Any tool the SDK adds later stays off. A sub-agent, a question or a written image is not listed.
const TOOLS = [
  'shell',
  'read',
  'edit',
  'delete',
  'grep',
  'glob',
  'ls',
  'semSearch',
  'mcp',
  'webSearch',
  'webFetch',
  'updateTodos',
  'readTodos',
  'readLints',
  'await',
];

// The SDK forgets these between processes: they go with each create and each resume.
function options(sdk: Sdk): AgentOptions {
  return {
    model: selection.model,
    tools: config.readOnly ? TOOLS.filter((tool) => tool !== 'delete') : TOOLS,
    // The last two write files no hook sees.
    disallowedTools: [
      'task',
      'askQuestion',
      'generateImage',
      'applyAgentDiff',
      ...(config.readOnly ? ['delete'] : []),
    ],
    mcpServers: {
      rucher: {
        type: 'http',
        url: config.mcp.url,
        headers: { Authorization: `Bearer ${config.mcp.token}` },
      },
    },
    local: {
      cwd: config.cwd,
      dirs: config.dirs,
      settingSources: ['project'],
      store: remembering(new sdk.JsonlLocalAgentStore(config.store)),
      ...(sandboxed ? { sandboxOptions: { enabled: true } } : {}),
      ...(config.autoReview ? { autoReview: true } : {}),
      onToolApproval: (request, context) => approve(request, context.signal),
    },
  };
}

function noSandbox(error: unknown): boolean {
  return sandboxed && /sandboxing is not supported/i.test((error as Error).message ?? '');
}

async function connectAgent(sdk: Sdk, agentId: string, resume: boolean): Promise<SDKAgent> {
  try {
    return resume
      ? await sdk.Agent.resume(agentId, options(sdk))
      : await sdk.Agent.create({ ...options(sdk), agentId });
  } catch (error) {
    if (!noSandbox(error)) throw error;
    sandboxed = false;
    post({ type: 'unsandboxed' });
    return connectAgent(sdk, agentId, resume);
  }
}

async function dropSandbox(): Promise<void> {
  sandboxed = false;
  post({ type: 'unsandboxed' });
  agent = await connectAgent(await load(), agent!.agentId, true);
}

async function open(message: Open): Promise<void> {
  const { agentId, resume } = message;
  config = message.config;
  held = message.held;
  try {
    const sdk = await load();
    catalogue = (await sdk.Cursor.models.list()) as CatalogueItem[];
    selection = selectModel(catalogue, config.model, config.effort);
    sandboxed = config.sandbox;
    await listen(config.hookSocket);
    agent = await connectAgent(sdk, agentId, resume);
    post({
      type: 'opened',
      agentId: agent.agentId,
      model: selection.model.id,
      ...(selection.effort ? { effort: selection.effort } : {}),
      ...(selection.window ? { window: selection.window } : {}),
    });
  } catch (error) {
    post({ type: 'failed', failure: failure(error) });
  }
}

const onDelta: NonNullable<SendOptions['onDelta']> = ({ update }) => {
  post({ type: 'update', update: update as never });
};

async function follow(run: Run, job: Job) {
  current = run;
  if (job.cancelled) await run.cancel();
  const result = await run.wait();
  current = undefined;
  // The runner learns what became of a message before the end of its turn.
  await Promise.all(steers);
  return result;
}

function finish(seq: number, result: Awaited<ReturnType<Run['wait']>>): void {
  const { status, error } = result;
  post({
    type: 'finished',
    seq,
    status,
    ...(status === 'error' ? { failure: failureOf(error ?? { message: 'the run failed' }) } : {}),
  });
}

type Delta = NonNullable<SendOptions['onDelta']>;

// The cut turn goes on from its last saved step. `unsaved`: Grok kept nothing of it, its prompt
// included.
async function takeUp(delta: Delta): Promise<Run | 'unsaved' | undefined> {
  for (let tries = 1; ; tries++) {
    try {
      return await agent!.resumeTurn?.({ model: selection.model, onDelta: delta });
    } catch (error) {
      const { code, isRetryable } = error as { code?: string; isRetryable?: boolean };
      if (code === 'resume_nothing_saved') return 'unsaved';
      if (failureOf(error).kind !== 'other') throw error;
      if (!(isRetryable || code === 'agent_busy') || tries === BUSY_TRIES) return undefined;
      await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
    }
  }
}

// Whether the taken up turn ends with the message steered into it.
async function steerInto(run: Run, text: string, moved: Promise<unknown>): Promise<boolean> {
  const offer = () =>
    run.steer!(text).then(
      (outcome) => outcome !== 'revert_to_followup',
      () => false,
    );
  if (await offer()) return true;
  // A turn just taken up refuses a steer until it has moved.
  await moved;
  return run.status === 'running' && offer();
}

function outgoing(parts: Outgoing[]): Outgoing {
  return {
    text: parts.map((part) => part.text).join('\n\n'),
    images: parts.flatMap((part) => part.images),
  };
}

// The SDK may only find at the first message that the sandbox cannot run.
async function deliver(message: Parameters<SDKAgent['send']>[0], delta: Delta): Promise<Run> {
  const own = { model: selection.model, onDelta: delta };
  try {
    return await agent!.send(message, own);
  } catch (error) {
    // This process alone runs the conversation: a run Grok still holds as active is a dead one's.
    if ((error as { code?: string }).code === 'agent_busy') {
      return agent!.send(message, { ...own, local: { force: true } });
    }
    if (!noSandbox(error)) throw error;
    await dropSandbox();
    return agent!.send(message, own);
  }
}

async function send(message: Send, job: Job): Promise<void> {
  const { seq, text, images } = message;
  const own = { text, images };
  if (message.effort && message.effort !== selection.effort) {
    try {
      selection = selectModel(catalogue, config.model, message.effort);
    } catch (error) {
      // The effort is refused, not the message.
      held.push(own);
      throw Object.assign(error as Error, { isRetryable: true });
    }
  }
  let lost: Outgoing[] = [];
  let taken = false;
  let over = false;
  // What went to Grok, to go again if the turn is cut before saving it.
  let parts: Outgoing[] = [];
  let saves: ((type: string) => boolean) | undefined;
  let saved = false;
  const delta: Delta = (args) => {
    if (saves?.((args.update as Update).type)) saved = true;
    return onDelta(args);
  };
  const reached = () => {
    // Too late once the turn is over: the message was held.
    if (over) return;
    taken = true;
    saves = proof();
    held = [];
    post({ type: 'started', seq });
  };
  // A refused message takes with it what was to go along: any of it may be what Grok refuses.
  const keep = (why: Failure) => {
    if (passes(why)) held.push(own);
    else held = [];
  };
  const ended = (result: Awaited<ReturnType<Run['wait']>>) => {
    over = true;
    if (!taken && result.status === 'cancelled') held.push(own);
    if (!taken && result.status === 'error') keep(failureOf(result.error));
    if (taken && !saved && result.status !== 'finished') {
      const again = result.status === 'cancelled' || passes(failureOf(result.error));
      held.push(...(again ? parts : [own]));
    }
    finish(seq, result);
  };
  if (message.cut) {
    let move!: () => void;
    const moved = new Promise<void>((resolve) => (move = resolve));
    const run = await takeUp((args) => {
      move();
      return delta(args);
    });
    if (run === 'unsaved') {
      if (message.lost) lost = [{ text: message.lost, images: [] }];
    } else if (run) {
      post({ type: 'taken-up', seq });
      parts = [...held, own];
      const whole = outgoing(parts);
      // A steered message carries text only.
      const steered =
        whole.images.length === 0 && run.steer
          ? steerInto(run, whole.text, Promise.race([moved, run.wait()])).then((taken) => {
              if (taken) reached();
              return taken;
            })
          : Promise.resolve(false);
      const result = await follow(run, job);
      // A steer that a cancel left unanswered must not be waited for.
      await (result.status === 'finished'
        ? steered
        : Promise.race([steered, new Promise((resolve) => setTimeout(resolve, STEER_ANSWER_MS))]));
      if (result.status !== 'finished' || taken) return ended(result);
    }
  }
  if (job.cancelled) {
    held.push(own);
    return post({ type: 'finished', seq, status: 'cancelled' });
  }
  parts = [...lost, ...held, own];
  const whole = outgoing(parts);
  let run: Run;
  try {
    run = await deliver(
      whole.images.length > 0
        ? {
            text: whole.text,
            images: whole.images.map(({ data, mediaType }) => ({ data, mimeType: mediaType })),
          }
        : whole.text,
      delta,
    );
  } catch (error) {
    keep(failure(error));
    throw error;
  }
  // Stopped before the run was there: Grok may not have kept the message.
  if (!job.cancelled) reached();
  ended(await follow(run, job));
}

async function summarize(): Promise<Run> {
  try {
    return await agent!.summarize();
  } catch (error) {
    if (!noSandbox(error)) throw error;
    await dropSandbox();
    return agent!.summarize();
  }
}

async function compact(seq: number, job: Job): Promise<void> {
  const run = await summarize();
  current = run;
  if (job.cancelled) await run.cancel();
  // summarize() takes no onDelta: its progress is only in the stream.
  for await (const message of run.stream()) {
    if (message.type === 'summary') post({ type: 'summary', status: message.status });
  }
  finish(seq, await follow(run, job));
}

function queue(seq: number, work: (job: Job) => Promise<void>, cancelled?: () => void): void {
  const job: Job = { seq, cancelled: false };
  jobs.push(job);
  chain = chain.then(async () => {
    try {
      // A failed open already said so.
      if (!agent) return;
      if (!job.cancelled) return await work(job);
      cancelled?.();
      post({ type: 'finished', seq, status: 'cancelled' });
    } catch (error) {
      current = undefined;
      post({ type: 'finished', seq, status: 'error', failure: failure(error) });
    } finally {
      jobs.splice(jobs.indexOf(job), 1);
    }
  });
}

// Only that one is stopped: what was asked after it still runs.
function cancel(seq: number): void {
  const job = jobs.find((one) => one.seq === seq);
  if (!job) return;
  job.cancelled = true;
  if (job === jobs[0]) void current?.cancel().catch(() => undefined);
}

// An ended run may never answer.
function unanswered(run: Run): Promise<'revert_to_followup'> {
  return new Promise((resolve) => {
    const late = () => setTimeout(() => resolve('revert_to_followup'), STEER_ANSWER_MS);
    void run.wait().then(late, late);
  });
}

async function steer(seq: number, text: string): Promise<void> {
  let outcome: 'delivered' | 'requeue' = 'requeue';
  try {
    const run = current;
    const answer = run?.steer && (await Promise.race([run.steer(text), unanswered(run)]));
    if (answer !== undefined && answer !== 'revert_to_followup') outcome = 'delivered';
  } catch {}
  post({ type: 'steered', seq, outcome });
}

// Closing the agent stops the background commands it started. A failed exit tells the runner they
// may not be.
async function shutdown(): Promise<void> {
  loginAbort?.abort();
  setTimeout(() => process.exit(1), DISPOSE_MS);
  try {
    await agent?.[Symbol.asyncDispose]();
  } catch {
    process.exit(1);
  }
  process.exit(0);
}

process.on('message', (message: ToWorker) => {
  switch (message.type) {
    case 'open':
      chain = chain.then(() => open(message));
      return;
    case 'send':
      return queue(
        message.seq,
        (job) => send(message, job),
        () => held.push({ text: message.text, images: message.images }),
      );
    case 'compact':
      return queue(message.seq, (job) => compact(message.seq, job));
    case 'steer': {
      const answered = steer(message.seq, message.text).finally(() => steers.delete(answered));
      steers.add(answered);
      return;
    }
    case 'cancel':
      return cancel(message.seq);
    case 'ping':
      return post({ type: 'pong' });
    case 'close':
      return void shutdown();
    case 'probe':
      return void probe();
    case 'login-status':
      return void loginStatus();
    case 'login':
      return void login();
    case 'login-cancel':
      return loginCancel();
    case 'verdict':
      verdicts.get(message.id)?.(message);
      verdicts.delete(message.id);
      return;
    case 'approval':
      approvals.get(message.id)?.(
        message.allow
          ? { kind: 'approved' }
          : { kind: 'rejected', reason: message.reason ?? 'Denied from a Rucher client' },
      );
      approvals.delete(message.id);
      return;
  }
});
process.on('disconnect', () => void shutdown());
