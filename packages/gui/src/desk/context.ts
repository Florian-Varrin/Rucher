import type { ContextGaugeView } from '@rucher/protocol';
import { formatTokens } from '../launch/launch.ts';
import { shortModel } from './status.ts';

export interface ContextGaugeText {
  text: string;
  warning: string | null;
}

// A compaction is suggested between two steps only: mid-turn, it would cut the agent's work.
export function contextGauge(gauge: ContextGaugeView, idle: boolean): ContextGaugeText {
  const used = formatTokens(gauge.tokens);
  const warning = gauge.compactSuggested && idle ? 'compaction suggested: /compact' : null;
  const limit = gauge.compactAt === undefined ? '' : ` / ${formatTokens(gauge.compactAt)}`;
  return { text: `ctx ${used}${limit}`, warning };
}

export interface StatusParts {
  model?: string | null | undefined;
  effort?: string | null | undefined;
  gauge?: ContextGaugeView | undefined;
}

// `opus · ctx 100k/1.0M (10%) · effort high`: what is unknown is left out.
export function statusLine({ model, effort, gauge }: StatusParts): string {
  const total = gauge && (gauge.window ?? gauge.compactAt);
  const context =
    gauge &&
    `ctx ${formatTokens(gauge.tokens)}${
      total ? `/${formatTokens(total)} (${Math.round((gauge.tokens / total) * 100)}%)` : ''
    }`;
  return [model && shortModel(model), context, effort && `effort ${effort}`]
    .filter(Boolean)
    .join(' · ');
}
