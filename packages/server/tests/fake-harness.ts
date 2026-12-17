import { randomUUID } from 'node:crypto';
import { AsyncQueue } from '@rucher/core';
import type {
  Effort,
  Harness,
  Runner,
  RunnerEvent,
  RunnerInput,
  StartOpts,
} from '@rucher/protocol';

// Echoes each message, asks a permission for a text that starts with "ask ", and fails the turn
// for one that starts with "fail ".
export class FakeRunner implements Runner {
  readonly id: string;
  readonly harnessRef: Promise<string>;
  readonly sent: RunnerInput[] = [];
  effort: Effort | undefined;
  closed = false;
  // Holds close() open, which then emits a late event as a real runner may.
  closeGate: Promise<void> | undefined;
  // The process died before it sent anything.
  died: Error | undefined;
  private readonly output = new AsyncQueue<RunnerEvent>();
  private readonly pending = new Map<string, (allow: boolean) => void>();

  constructor(
    readonly opts: StartOpts,
    readonly resumed: string | undefined,
  ) {
    this.id = resumed ?? opts.sessionId ?? randomUUID();
    this.harnessRef = Promise.resolve(this.id);
    this.effort = opts.effort;
  }

  async send(input: RunnerInput): Promise<void> {
    this.sent.push(input);
    this.output.push({ type: 'activity', activity: 'working' });
    if (input.text.startsWith('ask ')) {
      const id = randomUUID();
      const allowed = new Promise<boolean>((resolve) => this.pending.set(id, resolve));
      this.output.push({ type: 'activity', activity: 'waiting' });
      this.output.push({ type: 'permission', id, tool: 'Bash', input: { command: input.text } });
      void allowed.then((allow) => this.reply(allow ? 'allowed' : 'denied'));
      return;
    }
    if (input.text.startsWith('fail ')) {
      this.output.push({ type: 'turn-end', reason: 'failed' });
      return;
    }
    this.reply(`echo: ${input.text}`);
  }

  private reply(text: string): void {
    const messageId = randomUUID();
    this.output.push({ type: 'reasoning', messageId, text: 'thinking' });
    this.output.push({ type: 'delta', messageId, text });
    this.output.push({ type: 'message', messageId, role: 'assistant', text });
    this.output.push({ type: 'usage', inputTokens: 1, outputTokens: 1 });
    this.output.push({ type: 'turn-end', reason: 'done' });
  }

  resolvePermission(id: string, allow: boolean): boolean {
    const resolve = this.pending.get(id);
    if (!resolve) return false;
    this.pending.delete(id);
    this.output.push({ type: 'activity', activity: 'working' });
    resolve(allow);
    return true;
  }

  interrupt(): Promise<void> {
    for (const id of this.pending.keys()) {
      this.pending.delete(id);
      this.output.push({ type: 'permission-cancelled', id });
    }
    this.output.push({ type: 'turn-end', reason: 'interrupted' });
    return Promise.resolve();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.closeGate) {
      this.output.push({ type: 'activity', activity: 'working' });
      await this.closeGate;
    }
    this.output.close();
  }

  events(): AsyncIterable<RunnerEvent> {
    const died = this.died;
    if (!died) return this.output;
    return (async function* () {
      yield* [];
      throw died;
    })();
  }
}

type FakeHarness = Harness & { runners: FakeRunner[]; startError?: Error; streamError?: Error };

export function fakeHarness(): FakeHarness {
  const runners: FakeRunner[] = [];
  const make = (opts: StartOpts, resumed?: string) => {
    if (harness.startError) throw harness.startError;
    const runner = new FakeRunner(opts, resumed);
    runner.died = harness.streamError;
    runners.push(runner);
    return runner;
  };
  const harness: FakeHarness = {
    id: 'claude-code',
    runners,
    capabilities: {
      fork: false,
      resume: true,
      steer: true,
      permission: 'callback',
      multiRoot: true,
      writeFence: true,
      subagents: false,
      images: false,
      cost: false,
      compact: false,
      reasoning: true,
      effort: () => ['low', 'medium', 'high'],
    },
    models: () => Promise.resolve([{ id: 'fake', default: true }]),
    start: (opts) => make(opts),
    resume: (id, opts) => make(opts, id),
  };
  return harness;
}
