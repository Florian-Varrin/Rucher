import { type ChatTarget, parseChatInput } from '@rucher/protocol';

export interface Routed {
  target: ChatTarget;
  text: string;
}

// `@agent` and `@all` lead a message elsewhere; anything else goes to the open thread.
export function routeInput(
  input: string,
  current: string | null,
  agents: readonly string[],
): Routed {
  const parsed = parseChatInput(input, { agents, kinds: [] });
  if (parsed.type === 'message' && parsed.target.to !== 'main') {
    return { target: parsed.target, text: parsed.text };
  }
  const text = input.trim();
  return { target: current ? { to: 'agent', name: current } : { to: 'main' }, text };
}
