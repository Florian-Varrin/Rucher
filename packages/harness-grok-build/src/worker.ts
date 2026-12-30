// The process that holds the SDK: one per conversation, so what it prints, starts and breaks stays
// its own. No runtime import of a workspace package: node runs this file as it is.
import type { AgentOptions, Run, SDKAgent, SendOptions } from '@cursor/sdk';
import { failureOf } from './failure.ts';
import type { AgentConfig, Failure, FromWorker, Outgoing, ToWorker } from './ipc.ts';
import { type CatalogueItem, selectModel, type Selection } from './models.ts';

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
// How long a run that was stopped or failed leaves a steer to be answered.
const STEER_ANSWER_MS = 1000;

let agent: SDKAgent | undefined;
let catalogue: CatalogueItem[] = [];
let config: AgentConfig;
let selection: Selection;
let current: Run | undefined;
// What is asked and not done, the one under way first.
const jobs: Job[] = [];
let held: Outgoing[] = [];
// One run at a time: the SDK refuses a second one.
let chain: Promise<void> = Promise.resolve();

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

// The SDK forgets these between processes: they go with each create and each resume.
function options(sdk: Sdk): AgentOptions {
  return {
    model: selection.model,
    disallowedTools: ['task', 'askQuestion', ...(config.readOnly ? ['edit', 'delete'] : [])],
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
      store: new sdk.JsonlLocalAgentStore(config.store),
      ...(config.autoReview
        ? { autoReview: true }
        : {
            onToolApproval: async (request) =>
              request.kind === 'mcp' && request.serverName === 'rucher'
                ? { kind: 'approved' }
                : { kind: 'rejected', reason: 'Rucher cannot ask for this permission yet' },
          }),
    },
  };
}

async function open(message: Open): Promise<void> {
  const { agentId, resume } = message;
  config = message.config;
  held = message.held;
  try {
    const sdk = await load();
    catalogue = (await sdk.Cursor.models.list()) as CatalogueItem[];
    selection = selectModel(catalogue, config.model, config.effort);
    agent = resume
      ? await sdk.Agent.resume(agentId, options(sdk))
      : await sdk.Agent.create({ ...options(sdk), agentId });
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

async function send(message: Send, job: Job): Promise<void> {
  const { seq, text, images } = message;
  const own = { text, images };
  if (message.effort && message.effort !== selection.effort) {
    selection = selectModel(catalogue, config.model, message.effort);
  }
  let lost: Outgoing[] = [];
  let taken = false;
  let over = false;
  const reached = () => {
    // Too late once the turn is over: the message was held.
    if (over) return;
    taken = true;
    held = [];
    post({ type: 'started', seq });
  };
  const ended = (result: Awaited<ReturnType<Run['wait']>>) => {
    over = true;
    if (!taken && result.status === 'cancelled') held.push(own);
    finish(seq, result);
  };
  if (message.cut) {
    let move!: () => void;
    const moved = new Promise<void>((resolve) => (move = resolve));
    const run = await takeUp((args) => {
      move();
      return onDelta(args);
    });
    if (run === 'unsaved') {
      if (message.lost) lost = [{ text: message.lost, images: [] }];
    } else if (run) {
      post({ type: 'taken-up', seq });
      const whole = outgoing([...held, own]);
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
  const whole = outgoing([...lost, ...held, own]);
  const run = await agent!.send(
    whole.images.length > 0
      ? {
          text: whole.text,
          images: whole.images.map(({ data, mediaType }) => ({ data, mimeType: mediaType })),
        }
      : whole.text,
    { model: selection.model, onDelta },
  );
  // Stopped before the run was there: Grok may not have kept the message.
  if (!job.cancelled) reached();
  ended(await follow(run, job));
}

async function compact(seq: number, job: Job): Promise<void> {
  const run = await agent!.summarize();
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

async function steer(seq: number, text: string): Promise<void> {
  let outcome: 'delivered' | 'requeue' = 'requeue';
  try {
    const answer = await current?.steer?.(text);
    if (answer !== undefined && answer !== 'revert_to_followup') outcome = 'delivered';
  } catch {}
  post({ type: 'steered', seq, outcome });
}

// Closing the agent stops the background commands it started. A failed exit tells the runner they
// may not be.
async function shutdown(): Promise<void> {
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
    case 'steer':
      return void steer(message.seq, message.text);
    case 'cancel':
      return cancel(message.seq);
    case 'close':
      return void shutdown();
    case 'probe':
      return void probe();
  }
});
process.on('disconnect', () => void shutdown());
