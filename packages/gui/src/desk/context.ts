import type { ContextGaugeView } from '@rucher/protocol';
import { formatTokens } from '../launch/launch.ts';

export interface ContextGaugeText {
  text: string;
  warning: string | null;
}

// A compaction is suggested between two steps only: mid-turn, it would cut the agent's work.
export function contextGauge(gauge: ContextGaugeView, idle: boolean): ContextGaugeText {
  const used = formatTokens(gauge.tokens);
  const warning = gauge.compactSuggested && idle ? 'compaction suggested: /session compact' : null;
  const limit = gauge.compactAt === undefined ? '' : ` / ${formatTokens(gauge.compactAt)}`;
  return { text: `ctx ${used}${limit}`, warning };
}

// `ctx 84k/200k`: the total is the window, else the compaction threshold.
export function contextText(gauge: ContextGaugeView): string {
  const total = gauge.window ?? gauge.compactAt;
  return `ctx ${formatTokens(gauge.tokens)}${total ? `/${formatTokens(total)}` : ''}`;
}
