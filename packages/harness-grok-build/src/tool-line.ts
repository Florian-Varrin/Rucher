import { basename } from 'node:path';
import { describeRucherCall } from '@rucher/core';
import type { ToolAct, ToolCategory } from '@rucher/protocol';

export interface ToolLine {
  name: string;
  line: string;
  category: ToolCategory;
  target?: string;
  act: ToolAct;
  args?: string;
}

const LINE_MAX_CHARACTERS = 120;

function text(input: unknown, field: string): string | undefined {
  const value = (input as Record<string, unknown> | null | undefined)?.[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function short(value: string): string {
  const flat = value.replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '');
  return flat.length > LINE_MAX_CHARACTERS ? `${flat.slice(0, LINE_MAX_CHARACTERS - 1)}…` : flat;
}

// A path is cut at its start: its end names the file.
function shortPath(value: string): string {
  return value.length > LINE_MAX_CHARACTERS
    ? `…${value.slice(1 - LINE_MAX_CHARACTERS)}`
    : short(value);
}

interface Verb {
  verb: string;
  category: ToolCategory;
  field: string;
  act: (value: string | undefined) => ToolAct;
  args?: (value: string) => string;
}

const words = (text: string, now: string, many = text): ToolAct => ({ text, now, many });

const onFile = (done: string, doing: string): Pick<Verb, 'act' | 'args' | 'field'> => ({
  field: 'path',
  act: (value) => {
    const file = value === undefined ? 'a file' : short(basename(value));
    return {
      text: `${done} ${file}`,
      now: `${doing} ${file}`,
      many: `${done} {n} files`,
      ...(value === undefined ? {} : { key: value }),
    };
  },
  args: shortPath,
});

const searching = () => words('searched the code', 'searching the code');

// Grok's common tools, by the type the SDK gives them.
const VERBS: Record<string, Verb> = {
  read: { verb: 'reads', category: 'read', ...onFile('read', 'reading') },
  edit: { verb: 'edits', category: 'edit', ...onFile('edited', 'editing') },
  write: { verb: 'writes', category: 'edit', ...onFile('wrote', 'writing') },
  delete: { verb: 'deletes', category: 'edit', ...onFile('deleted', 'deleting') },
  shell: {
    verb: 'runs',
    category: 'run',
    field: 'command',
    act: () => words('ran a command', 'running a command', 'ran {n} commands'),
  },
  grep: { verb: 'searches', category: 'search', field: 'pattern', act: searching },
  semSearch: { verb: 'searches', category: 'search', field: 'query', act: searching },
  glob: {
    verb: 'lists',
    category: 'search',
    field: 'globPattern',
    act: () => words('listed files', 'listing files'),
  },
  ls: {
    verb: 'lists',
    category: 'search',
    field: 'path',
    act: () => words('listed files', 'listing files'),
    args: shortPath,
  },
};

// An MCP call is named as other harnesses name it, so what follows Rucher's tools reads it too.
function mcpCall(input: unknown): ToolLine {
  const server = text(input, 'providerIdentifier') ?? 'mcp';
  const tool = text(input, 'toolName') ?? 'tool';
  const name = `mcp__${server}__${tool}`;
  const own =
    server === 'rucher' ? describeRucherCall(tool, (input as { args?: unknown }).args) : undefined;
  return {
    name,
    line: `uses ${name}`,
    category: 'other',
    ...(own ?? { act: words(`used ${server}`, `using ${server}`), args: tool }),
  };
}

export function categoryOf(type: string): ToolCategory {
  return VERBS[type]?.category ?? 'other';
}

// Only the common tools and Rucher's are translated; any other one is named.
export function describeTool(type: string, input: unknown): ToolLine {
  if (type === 'mcp') return mcpCall(input);
  const known = VERBS[type];
  if (!known) {
    return {
      name: type,
      line: `uses ${type}`,
      category: 'other',
      act: words(`used ${type}`, `using ${type}`),
    };
  }
  const { verb, category } = known;
  const target = text(input, known.field);
  const act = known.act(target);
  if (target === undefined) return { name: type, line: verb, category, act };
  return {
    name: type,
    line: `${verb} \`${short(target)}\``,
    category,
    target,
    act,
    args: (known.args ?? short)(target),
  };
}
