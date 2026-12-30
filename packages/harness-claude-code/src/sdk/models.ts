import type { ModelInfo as SdkModel } from '@anthropic-ai/claude-agent-sdk';
import { type Effort, EFFORTS, type ModelInfo, modelNamed } from '@rucher/protocol';

function modelOf(row: SdkModel): ModelInfo {
  return {
    id: row.value,
    label: row.displayName,
    ...(row.value === 'default' ? { default: true } : {}),
    ...(row.resolvedModel ? { resolved: row.resolvedModel } : {}),
    efforts: row.supportsEffort ? [...(row.supportedEffortLevels ?? EFFORTS)] : [],
  };
}

// Long enough for a healthy process to answer.
const WAIT_MS = 3000;
const RETRY_AFTER_MS = 5 * 60_000;

function within<T>(promise: Promise<T>, limit: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, limit, undefined);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// The account's models, kept from the first read that succeeds. A slow or failed read is waited
// for once: later ones answer at once while it is tried again behind them.
export class ModelCatalogue {
  private models: ModelInfo[] | undefined;
  private reading: Promise<ModelInfo[]> | undefined;
  private unread = false;
  private failedAt: number | undefined;

  constructor(
    private readonly wait = WAIT_MS,
    private readonly retryAfter = RETRY_AFTER_MS,
  ) {}

  get known(): boolean {
    return this.models !== undefined;
  }

  keep(rows: readonly SdkModel[]): ModelInfo[] {
    const models = rows.map(modelOf);
    if (models.length) this.models = models;
    return models;
  }

  async read(fetch: () => Promise<SdkModel[]>): Promise<ModelInfo[]> {
    if (this.models) return this.models;
    const due = this.failedAt === undefined || Date.now() - this.failedAt >= this.retryAfter;
    if (!this.reading && due) this.reading = this.probe(fetch);
    const models = this.unread || !this.reading ? undefined : await within(this.reading, this.wait);
    if (models) return models;
    this.unread = true;
    throw new Error("The account's models are not read yet");
  }

  private probe(fetch: () => Promise<SdkModel[]>): Promise<ModelInfo[]> {
    const reading = fetch()
      .then(
        (rows) => this.keep(rows),
        (error: unknown) => {
          this.failedAt = Date.now();
          this.unread = true;
          throw error;
        },
      )
      .finally(() => {
        this.reading = undefined;
      });
    // It may fail after every reader has stopped waiting.
    reading.catch(() => undefined);
    return reading;
  }

  // Every effort for a model it does not know: it may well exist.
  efforts(model: string): Effort[] {
    return modelNamed(this.models ?? [], model)?.efforts ?? [...EFFORTS];
  }
}
