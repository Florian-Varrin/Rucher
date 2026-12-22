// A thread: the discussion of one item, by its id.
export type ChatTarget =
  | { to: 'main' }
  | { to: 'all' }
  | { to: 'agent'; name: string }
  | { to: 'thread'; id: number };

export type ChatInput =
  | { type: 'message'; target: ChatTarget; text: string }
  | { type: 'agent'; kind?: string; name: string; instructions: string }
  | {
      type: 'incomplete';
      command: 'agent';
      missing: 'name' | 'instructions';
      kind?: string;
      name?: string;
    }
  | { type: 'command'; name: string; args: string };

export interface ChatContext {
  agents: readonly string[];
  kinds: readonly string[];
}

const MENTION = /^@([\w.-]+)(?:\s+([\s\S]*))?$/;
const SLASH = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/;

// The command a message calls by name; a path such as /srv/shop is none.
export function slashName(text: string): string | null {
  return SLASH.exec(text.trim())?.[1] ?? null;
}

// Slash commands other than /agent pass through for the harness to run.
export function parseChatInput(input: string, context: ChatContext): ChatInput {
  const text = input.trim();
  const slash = SLASH.exec(text);
  if (slash) {
    const [, name = '', args = ''] = slash;
    return name === 'agent'
      ? parseAgent(args, context)
      : { type: 'command', name, args: args.trim() };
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

function parseAgent(args: string, context: ChatContext): ChatInput {
  let [word, after] = firstWord(args.trim());
  let kind: string | undefined;
  if (word !== undefined && context.kinds.includes(word)) {
    kind = word;
    [word, after] = firstWord(after);
  }
  const known = kind === undefined ? {} : { kind };
  if (word === undefined)
    return { type: 'incomplete', command: 'agent', missing: 'name', ...known };
  if (after === '') {
    return { type: 'incomplete', command: 'agent', missing: 'instructions', ...known, name: word };
  }
  return { type: 'agent', ...known, name: word, instructions: after };
}

function firstWord(text: string): [string | undefined, string] {
  const match = /^(\S+)\s*([\s\S]*)$/.exec(text);
  return match ? [match[1], (match[2] ?? '').trim()] : [undefined, ''];
}
