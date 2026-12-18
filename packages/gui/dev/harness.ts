import { randomUUID } from 'node:crypto';
import { AsyncQueue } from '@rucher/core';
import type { Harness, Runner, RunnerEvent, RunnerInput, StartOpts } from '@rucher/protocol';

// A scripted main, so the dev server needs no model: it echoes each message, and asks a
// permission for a text that starts with "ask ".
class ScriptedRunner implements Runner {
  readonly id: string;
  readonly harnessRef: Promise<string>;
  private readonly output = new AsyncQueue<RunnerEvent>();
  private readonly pending = new Map<string, (allow: boolean) => void>();

  constructor(id: string) {
    this.id = id;
    this.harnessRef = Promise.resolve(id);
  }

  send(input: RunnerInput): Promise<void> {
    this.output.push({ type: 'activity', activity: 'working' });
    const command = /^ask (.+)$/s.exec(input.text)?.[1];
    if (command) {
      const id = randomUUID();
      this.pending.set(id, (allow) => this.reply(allow ? `ran: ${command}` : 'denied'));
      this.output.push({ type: 'activity', activity: 'waiting' });
      this.output.push({ type: 'permission', id, tool: 'Bash', input: { command } });
    } else this.reply(`echo: ${input.text}`);
    return Promise.resolve();
  }

  private reply(text: string): void {
    const messageId = randomUUID();
    this.output.push({ type: 'message', messageId, role: 'assistant', text });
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
    for (const id of this.pending.keys()) this.output.push({ type: 'permission-cancelled', id });
    this.pending.clear();
    this.output.push({ type: 'turn-end', reason: 'interrupted' });
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.output.close();
    return Promise.resolve();
  }

  events(): AsyncIterable<RunnerEvent> {
    return this.output;
  }
}

export function scriptedHarness(): Harness {
  const make = (opts: StartOpts, resumed?: string) =>
    new ScriptedRunner(resumed ?? opts.sessionId ?? randomUUID());
  return {
    id: 'claude-code',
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
      reasoning: false,
      effort: () => [],
    },
    models: () => Promise.resolve([{ id: 'scripted', default: true }]),
    start: (opts) => make(opts),
    resume: (id, opts) => make(opts, id),
  };
}
