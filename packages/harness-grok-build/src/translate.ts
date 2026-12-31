import { randomUUID } from 'node:crypto';
import type { RunnerEvent } from '@rucher/protocol';
import type { Update } from './ipc.ts';
import { categoryOf, describeTool, type ToolLine } from './tool-line.ts';

type Tool = Extract<RunnerEvent, { type: 'tool' }>;

const NO_RESULT = 'No result: the call was refused or cut';

interface Call extends ToolLine {
  // The model call that asked for it.
  step: number;
}

interface Result {
  status?: string;
  value?: unknown;
  error?: unknown;
}

// What a call gave back, and whether it failed.
function outcome(type: string, result: unknown): { status: 'done' | 'failed'; output: unknown } {
  const { status, value, error } = (result ?? {}) as Result;
  if (status !== 'success') {
    const { message } = (error ?? {}) as { message?: unknown };
    return { status: 'failed', output: message ?? error ?? status };
  }
  const given = (value ?? {}) as Record<string, unknown>;
  if (type !== 'shell') {
    return { status: given.isError === true ? 'failed' : 'done', output: value };
  }
  return {
    status: typeof given.exitCode === 'number' && given.exitCode !== 0 ? 'failed' : 'done',
    output: [given.stdout, given.stderr].filter(Boolean).join(''),
  };
}

export interface TurnTokens {
  input: number;
  output: number;
  cacheRead: number;
  first?: number;
  last?: number;
}

// The SDK's updates to runner events, one turn after another.
export class Translator {
  // The message of the model call under way, which its text, thoughts and calls belong to.
  private message: string | undefined;
  private text = '';
  private thought = '';
  private step = 0;
  private doing: 'thinking' | 'writing' | 'call' | null = null;
  private readonly open = new Map<string, Call>();
  private calls: TurnTokens = { input: 0, output: 0, cacheRead: 0 };
  // The turn's own total, which only a turn that ends on its own gives.
  private total: TurnTokens | undefined;
  // The whole prompt of the last model call, cache included.
  contextTokens: number | undefined;

  // What the last model call read no longer holds.
  forgetContext(): void {
    this.contextTokens = undefined;
  }

  get messageId(): string {
    return (this.message ??= randomUUID());
  }

  turnTokens(): number {
    return this.calls.input - this.calls.cacheRead + this.calls.output;
  }

  update(update: Update): RunnerEvent[] {
    switch (update.type) {
      case 'thinking-delta':
        this.thought += update.text ?? '';
        return [...this.dropped(), ...this.progress('thinking')];
      case 'thinking-completed': {
        const text = this.thought;
        this.thought = '';
        const events = this.progress(null);
        if (!text) return events;
        const duration = update.thinkingDurationMs;
        return [
          ...events,
          {
            type: 'reasoning',
            messageId: this.messageId,
            text,
            ...(duration === undefined ? {} : { durationMs: duration }),
          },
        ];
      }
      case 'text-delta': {
        const text = update.text ?? '';
        this.text += text;
        return [
          ...this.dropped(),
          ...this.progress('writing'),
          { type: 'delta', messageId: this.messageId, text },
        ];
      }
      case 'partial-tool-call':
        return [...this.dropped(), ...this.progress('call', update.toolCall?.type)];
      case 'tool-call-started':
        return [...this.dropped(), ...this.progress(null), this.started(update)];
      case 'tool-call-completed':
        return [this.completed(update)];
      case 'model-call-completed': {
        const events = [...this.dropped(), ...this.progress(null), ...this.written()];
        const { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0 } = update.usage ?? {};
        this.contextTokens = inputTokens;
        this.calls = {
          input: this.calls.input + inputTokens,
          output: this.calls.output + outputTokens,
          cacheRead: this.calls.cacheRead + cacheReadTokens,
          first: this.calls.first ?? inputTokens,
          last: inputTokens,
        };
        this.message = undefined;
        this.step++;
        return events;
      }
      case 'turn-ended':
        if (update.usage) {
          const { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0 } = update.usage;
          // A turn taken up again, then followed by a message, ends twice.
          this.total = {
            input: (this.total?.input ?? 0) + inputTokens,
            output: (this.total?.output ?? 0) + outputTokens,
            cacheRead: (this.total?.cacheRead ?? 0) + cacheReadTokens,
          };
        }
        return [];
      default:
        return [];
    }
  }

  // Ends the turn: what was being written, the calls left without an end, and its usage.
  end(): RunnerEvent[] {
    const events: RunnerEvent[] = [...this.progress(null), ...this.written()];
    events.push(...this.close(() => true));
    const { first, last } = this.calls;
    const { input, output, cacheRead } = this.total ?? this.calls;
    if (input || output) {
      events.push({
        type: 'usage',
        inputTokens: input - cacheRead,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        ...(first === undefined ? {} : { firstContextTokens: first }),
        ...(last === undefined ? {} : { lastContextTokens: last }),
      });
    }
    this.calls = { input: 0, output: 0, cacheRead: 0 };
    this.total = undefined;
    this.message = undefined;
    this.thought = '';
    return events;
  }

  // The message as it stands, once; a later text starts another one.
  written(): RunnerEvent[] {
    const text = this.text;
    this.text = '';
    if (!text) return [];
    return [{ type: 'message', messageId: this.messageId, role: 'assistant', text }];
  }

  // What is written from here on is another message.
  split(): RunnerEvent[] {
    const events = this.written();
    this.message = undefined;
    return events;
  }

  // A refused call never ends in the SDK's updates: the model moving on closes it.
  private dropped(): RunnerEvent[] {
    return this.close((call) => call.step < this.step);
  }

  private close(which: (call: Call) => boolean): RunnerEvent[] {
    return [...this.open]
      .filter(([, call]) => which(call))
      .map(([id, call]): Tool => {
        const { step: _, ...described } = call;
        this.open.delete(id);
        return { type: 'tool', id, ...described, raw: null, status: 'failed', output: NO_RESULT };
      });
  }

  private progress(doing: Translator['doing'], type?: string): RunnerEvent[] {
    if (doing === this.doing) return [];
    this.doing = doing;
    return [
      {
        type: 'progress',
        doing,
        ...(doing === 'call' ? { category: categoryOf(type ?? '') } : {}),
      },
    ];
  }

  private started(update: Update): Tool {
    const id = toolId(update.callId);
    const described = describeTool(update.toolCall?.type ?? 'tool', update.toolCall?.args);
    this.open.set(id, { ...described, step: this.step });
    return { type: 'tool', id, ...described, raw: update.toolCall?.args, status: 'started' };
  }

  private completed(update: Update): Tool {
    const id = toolId(update.callId);
    const type = update.toolCall?.type ?? 'tool';
    const { step: _, ...described } = this.open.get(id) ?? {
      ...describeTool(type, update.toolCall?.args),
      step: this.step,
    };
    this.open.delete(id);
    return { type: 'tool', id, ...described, raw: null, ...outcome(type, update.toolCall?.result) };
  }
}

// Grok's call ids hold a line break.
export function toolId(callId: string | undefined): string {
  return (callId ?? '').replace(/\s+/g, '_');
}
