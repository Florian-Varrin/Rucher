import type { NextOptionData } from '@rucher/protocol';
import type { HarnessCommands } from './store.ts';
import type { SlashCommand } from '../shell/slash.ts';
import type { AgentView } from '../desk/status.ts';
import { statusEmoji } from '../desk/status.ts';
import { typedForm } from '../report/options.ts';

export interface Row {
  // What the row writes in place of the word being typed.
  insert: string;
  label: string;
  detail: string;
  // The heading it goes under, when there are several.
  group?: string;
}

export interface Suggested {
  // Where the word being typed starts.
  from: number;
  rows: Row[];
  // The word is already the first row's: alone, it leaves nothing to complete.
  complete: boolean;
}

export type AgentChoice = Pick<AgentView, 'name' | 'kind' | 'status' | 'actionText'>;

export interface CompletionData {
  commands: readonly SlashCommand[];
  kinds: readonly string[];
  // Empty where a message only reaches the main.
  agents: readonly AgentChoice[];
  // The agents a desk action can be taken on.
  waiting: readonly AgentChoice[];
  // The harness's own commands, under its name; null where none can be sent.
  harness?: { name: string; commands: () => Promise<HarnessCommands> } | null;
  // The actions the server offers now on a waiting agent.
  options(agent: string): Promise<readonly NextOptionData[]>;
}

// The names that start with the word first, then those that contain it.
export function ranked<T>(items: readonly T[], nameOf: (item: T) => string, word: string): T[] {
  const needle = word.toLowerCase();
  const names = items.map((item) => ({ item, name: nameOf(item).toLowerCase() }));
  return [
    ...names.filter(({ name }) => name === needle),
    ...names.filter(({ name }) => name !== needle && name.startsWith(needle)),
    ...names.filter(({ name }) => !name.startsWith(needle) && name.includes(needle)),
  ].map(({ item }) => item);
}

export function agentRows(agents: readonly AgentChoice[], word: string, lead = ''): Row[] {
  return ranked(agents, (agent) => agent.name, word).map((agent) => ({
    insert: `${lead}${agent.name} `,
    label: `${lead}${agent.name}`,
    detail: [agent.kind, statusEmoji(agent.status), agent.actionText].filter(Boolean).join(' · '),
  }));
}

function suggested(from: number, word: string, rows: Row[]): Suggested | null {
  if (rows.length === 0) return null;
  return { from, rows, complete: word !== '' && rows[0]!.label === word };
}

async function argument(
  command: SlashCommand,
  args: string,
  from: number,
  data: CompletionData,
): Promise<Suggested | null> {
  const words = args.split(/\s+/);
  const word = words.at(-1)!;
  const start = from + args.length - word.length;
  switch (command.params[words.length - 1]) {
    case 'kind': {
      const kinds = ranked(data.kinds, (kind) => kind, word);
      return suggested(
        start,
        word,
        kinds.map((kind) => ({ insert: `${kind} `, label: kind, detail: '' })),
      );
    }
    case 'agent': {
      const lead = word.startsWith('@') ? '@' : '';
      return suggested(start, word, agentRows(data.waiting, word.slice(lead.length), lead));
    }
    case 'action': {
      const name = words.at(-2)!.replace(/^@/, '');
      if (!data.waiting.some((agent) => agent.name === name)) return null;
      const options = ranked(await data.options(name), typedForm, word);
      return suggested(
        start,
        word,
        options.map((option) => ({
          insert: typedForm(option),
          label: typedForm(option),
          detail: `${option.label}${option.recommended ? ' (Recommended)' : ''}`,
        })),
      );
    }
    default:
      return null;
  }
}

const DETAIL_MAX = 90;

function firstLine(text: string): string {
  const line = text.trim().split('\n')[0]!;
  return line.length > DETAIL_MAX ? `${line.slice(0, DETAIL_MAX - 1)}…` : line;
}

// A plugin's skill is also found by what follows its colon.
function harnessRows(commands: HarnessCommands, word: string, group: string): Row[] {
  const names = ({ name, aliases = [] }: HarnessCommands[number]) =>
    [name, name.slice(name.indexOf(':') + 1), ...aliases].map((each) => each.toLowerCase());
  return commands
    .filter((command) => names(command).some((name) => name.startsWith(word)))
    .sort((left, right) => Number(names(right).includes(word)) - Number(names(left).includes(word)))
    .map(({ name, args, description }) => ({
      insert: `/${name}${args ? ' ' : ''}`,
      label: `/${name}`,
      detail: [args, firstLine(description)].filter(Boolean).join(' · '),
      group,
    }));
}

export function harnessName(id: string): string {
  return id
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

// What to suggest for the text before the cursor: `/` and `@` count only where they route the
// message, at its start.
export async function suggest(text: string, data: CompletionData): Promise<Suggested | null> {
  const mention = /^@([\w.-]*)$/.exec(text);
  if (mention) {
    if (data.agents.length === 0) return null;
    const word = mention[1]!;
    const all = ranked(['all'], (name) => name, word).map(() => ({
      insert: '@all ',
      label: '@all',
      detail: 'the session and every agent at work',
    }));
    return suggested(0, text, [...agentRows(data.agents, word, '@'), ...all]);
  }
  const slash = /^\/([\w:.-]*)$/.exec(text);
  if (slash) {
    const word = slash[1]!.toLowerCase();
    const rows = data.commands
      .filter((command) => command.available && command.name.startsWith(word))
      .sort((left, right) => Number(right.name === word) - Number(left.name === word))
      .map((command) => ({
        insert: `/${command.name}${command.args ? ' ' : ''}`,
        label: `/${command.name}`,
        detail: [command.args, command.explain].filter(Boolean).join(' · '),
      }));
    const own = new Set(data.commands.map((command) => command.name));
    const listed = (await data.harness?.commands()) ?? [];
    const others = harnessRows(
      listed.filter((command) => !own.has(command.name)),
      word,
      data.harness?.name ?? '',
    );
    if (others.length === 0) return suggested(0, text, rows);
    return suggested(0, text, [...rows.map((row) => ({ ...row, group: 'Rucher' })), ...others]);
  }
  const called = /^\/([\w-]+)\s+([^\n]*)$/.exec(text);
  const command = called && data.commands.find((item) => item.name === called[1]);
  if (!command || !command.available) return null;
  return argument(command, called[2]!, text.length - called[2]!.length, data);
}
