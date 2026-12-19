import { type ChatInput, type ChatTarget, parseChatInput } from '@rucher/protocol';

export interface Routed {
  target: ChatTarget;
  text: string;
}

export type RoutedInput = Routed | Extract<ChatInput, { type: 'agent' | 'incomplete' }>;

// `@agent` and `@all` lead a message elsewhere; `/agent` launches; anything else goes to the open thread.
export function routeInput(
  input: string,
  current: string | null,
  agents: readonly string[],
  kinds: readonly string[] = [],
): RoutedInput {
  const parsed = parseChatInput(input, { agents, kinds });
  if (parsed.type === 'agent' || parsed.type === 'incomplete') return parsed;
  if (parsed.type === 'message' && parsed.target.to !== 'main') {
    return { target: parsed.target, text: parsed.text };
  }
  const text = input.trim();
  return { target: current ? { to: 'agent', name: current } : { to: 'main' }, text };
}
