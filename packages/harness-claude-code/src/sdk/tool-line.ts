import { basename } from 'node:path';
import { toolsFor, type ToolDefinition } from '@rucher/core';
import type { PermissionQuestion, ToolAct, ToolCategory } from '@rucher/protocol';

export interface ToolLine {
  line: string;
  category: ToolCategory;
  target?: string;
  act: ToolAct;
  args?: string;
}

const LINE_MAX_CHARACTERS = 120;

function text(input: unknown, field: string): string | undefined {
  const value = (input as Record<string, unknown> | null)?.[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function short(value: string): string {
  // Not \s: a no-break or wide space is part of a shell word, and a client escapes it.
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
  field: (input: unknown) => string | undefined;
  act: (value: string | undefined, input: unknown) => ToolAct;
  args?: (value: string) => string;
}

const onFile = (done: string, doing: string): Pick<Verb, 'act' | 'args'> => ({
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

const words = (text: string, now: string, many = text): ToolAct => ({ text, now, many });

const path = (input: unknown) => text(input, 'file_path');
const pattern = (input: unknown) => text(input, 'pattern');

const VERBS: Record<string, Verb> = {
  Read: { verb: 'reads', category: 'read', field: path, ...onFile('read', 'reading') },
  Edit: { verb: 'edits', category: 'edit', field: path, ...onFile('edited', 'editing') },
  MultiEdit: { verb: 'edits', category: 'edit', field: path, ...onFile('edited', 'editing') },
  Write: { verb: 'writes', category: 'edit', field: path, ...onFile('wrote', 'writing') },
  NotebookEdit: {
    verb: 'edits',
    category: 'edit',
    field: (input) => text(input, 'notebook_path'),
    ...onFile('edited', 'editing'),
  },
  Bash: {
    verb: 'runs',
    category: 'run',
    field: (input) => text(input, 'command'),
    act: (_command, input) =>
      (input as { run_in_background?: unknown } | null)?.run_in_background === true
        ? words(
            'started a background command',
            'starting a background command',
            'started {n} background commands',
          )
        : words('ran a command', 'running a command', 'ran {n} commands'),
  },
  Grep: {
    verb: 'searches',
    category: 'search',
    field: pattern,
    act: () => words('searched the code', 'searching the code'),
  },
  Glob: {
    verb: 'lists',
    category: 'search',
    field: pattern,
    act: () => words('listed files', 'listing files'),
  },
  WebFetch: {
    verb: 'fetches',
    category: 'read',
    field: (input) => text(input, 'url'),
    act: (url) => {
      const host = (url !== undefined && URL.parse(url)?.host) || 'a page';
      return {
        ...words(`fetched ${host}`, `fetching ${host}`, 'fetched {n} pages'),
        ...(url === undefined ? {} : { key: url }),
      };
    },
  },
  WebSearch: {
    verb: 'searches the web for',
    category: 'search',
    field: (input) => text(input, 'query'),
    act: () => words('searched the web', 'searching the web'),
  },
};

const RUCHER_TOOL = /^mcp__(?:rucher|plugin_rucher_[^_]+)__(.+)$/;
const MCP_TOOL = /^mcp__(.+?)__(.+)$/;

let rucherTools: Map<string, ToolDefinition> | undefined;

function rucherTool(name: string): ToolDefinition | undefined {
  rucherTools ??= new Map(
    [...toolsFor('interactive'), ...toolsFor('server')].map((tool) => [tool.name, tool]),
  );
  const own = RUCHER_TOOL.exec(name)?.[1];
  return own === undefined ? undefined : rucherTools.get(own);
}

// What tells one call of a Rucher tool from another.
const ARGUMENT_FIELDS = [
  'name',
  'names',
  'kind',
  'cold',
  'fork',
  'mode',
  'step',
  'status',
  'type',
  'agent',
  'text',
  'query',
  'path',
  'ref',
  'proposal',
];

function rucherArgs(input: Record<string, unknown>): string | undefined {
  const parts = ARGUMENT_FIELDS.flatMap((field) => {
    const value = input[field];
    if (value === true) return [field];
    if (Array.isArray(value)) return [value.join(', ')];
    return typeof value === 'string' || typeof value === 'number' ? [String(value)] : [];
  });
  return parts.length > 0 ? short(parts.join(' · ')) : undefined;
}

// `mcp__plugin_playwright_playwright__browser_click` is used as `playwright`.
function otherTool(name: string): Pick<ToolLine, 'act' | 'args'> {
  if (name === 'AskUserQuestion') {
    return { act: words('asked a question', 'asking a question', 'asked {n} times') };
  }
  const [, server, tool] = MCP_TOOL.exec(name) ?? [];
  const used = server?.replace(/^(?:claude_ai_|plugin_[^_]+_)/, '').replaceAll('_', ' ') ?? name;
  return {
    act: words(`used ${used}`, `using ${used}`),
    ...(tool === undefined ? {} : { args: tool }),
  };
}

export function categoryOf(name: string): ToolCategory {
  return VERBS[name]?.category ?? 'other';
}

// Only the common tools and Rucher's are translated; any other one is named.
export function describeTool(name: string, input: unknown): ToolLine {
  const known = VERBS[name];
  if (!known) {
    const line: ToolLine = { line: `uses ${name}`, category: 'other', ...otherTool(name) };
    const own = rucherTool(name);
    if (!own) return line;
    const fields = (input ?? {}) as Record<string, unknown>;
    const args = rucherArgs(fields);
    return {
      line: line.line,
      category: line.category,
      act: own.act(fields),
      ...(args === undefined ? {} : { args }),
    };
  }
  const target = known.field(input);
  const act = known.act(target, input);
  if (target === undefined) return { line: known.verb, category: known.category, act };
  return {
    line: `${known.verb} \`${short(target)}\``,
    category: known.category,
    target,
    act,
    args: (known.args ?? short)(target),
  };
}

// AskUserQuestion's input as plain data; null when it carries no question.
export function questionOf(input: unknown): PermissionQuestion | null {
  const questions = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(questions)) return null;
  const parsed = questions.flatMap((item: unknown): PermissionQuestion['questions'] => {
    const question = (item ?? {}) as Record<string, unknown>;
    if (typeof question.question !== 'string') return [];
    const options = Array.isArray(question.options) ? question.options : [];
    return [
      {
        text: question.question,
        header: typeof question.header === 'string' ? question.header : '',
        options: options.flatMap((option: unknown) => {
          const { label, description } = (option ?? {}) as Record<string, unknown>;
          return typeof label === 'string'
            ? [{ label, ...(typeof description === 'string' ? { description } : {}) }]
            : [];
        }),
        multiSelect: question.multiSelect === true,
      },
    ];
  });
  return parsed.length > 0 ? { questions: parsed } : null;
}

// The answers by question index, as AskUserQuestion reads them: by question text, a multi-select
// joining its labels with commas.
export function answersByText(
  input: unknown,
  answers: Record<string, string | string[]>,
): Record<string, string> {
  const questions = questionOf(input)?.questions ?? [];
  const byText: Record<string, string> = {};
  for (const [index, answer] of Object.entries(answers)) {
    const question = questions[Number(index)];
    if (question) byText[question.text] = Array.isArray(answer) ? answer.join(', ') : answer;
  }
  return byText;
}
