// A thread: the discussion of one item, by its id.
export type ChatTarget =
  | { to: 'main' }
  | { to: 'all' }
  | { to: 'agent'; name: string }
  | { to: 'thread'; id: number };

export type ChatInput =
  | { type: 'message'; target: ChatTarget; text: string }
  | { type: 'command'; name: string; args: string };

export interface ChatContext {
  agents: readonly string[];
}

const MENTION = /^@([\w.-]+)(?:\s+([\s\S]*))?$/;
const SLASH = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/;

// The command a message calls by name; a path such as /srv/shop is none.
export function slashName(text: string): string | null {
  return SLASH.exec(text.trim())?.[1] ?? null;
}

// Slash commands pass through for the harness to run.
export function parseChatInput(input: string, context: ChatContext): ChatInput {
  const text = input.trim();
  const slash = SLASH.exec(text);
  if (slash) {
    const [, name = '', args = ''] = slash;
    return { type: 'command', name, args: args.trim() };
  }
  const mention = MENTION.exec(text);
  if (mention) {
    const [, name = '', rest = ''] = mention;
    if (name === 'all') return { type: 'message', target: { to: 'all' }, text: rest.trim() };
    if (context.agents.includes(name)) {
      return { type: 'message', target: { to: 'agent', name }, text: rest.trim() };
    }
  }
  return { type: 'message', target: { to: 'main' }, text };
}
