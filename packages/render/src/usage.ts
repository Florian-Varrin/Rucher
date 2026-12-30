import type { CarnetEvent } from '@rucher/carnet';
import type { TranscriptUsage } from '@rucher/carnet';

export function eventUsage(event: Pick<CarnetEvent, 'payload'>): TranscriptUsage | undefined {
  const usage = (event.payload as { usage?: unknown } | null)?.usage;
  if (!usage || typeof usage !== 'object') return undefined;
  const value = usage as Record<string, unknown>;
  return typeof value.turns === 'number' && typeof value.firstContext === 'number'
    ? (value as unknown as TranscriptUsage)
    : undefined;
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}k`;
  return String(count);
}

// Input counts every token the model read, cached or not: that is what a fork's inherited
// conversation multiplies.
export function formatUsage(usage: TranscriptUsage): string {
  const input = usage.input + usage.cacheRead + usage.cacheCreation;
  const start = usage.firstContext ? ` · starts at ${formatTokens(usage.firstContext)}` : '';
  return `${formatTokens(input)} in · ${formatTokens(usage.output)} out${start} · ${usage.turns} turns`;
}
