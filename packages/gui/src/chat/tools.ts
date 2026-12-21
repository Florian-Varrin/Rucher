export type ToolStatus = 'started' | 'done' | 'failed';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  status: ToolStatus;
  output?: unknown;
}

const VERBS: Record<string, { done: string; doing: string }> = {
  Read: { done: 'Read', doing: 'reads' },
  Write: { done: 'Wrote', doing: 'writes' },
  Edit: { done: 'Edited', doing: 'edits' },
  MultiEdit: { done: 'Edited', doing: 'edits' },
  NotebookEdit: { done: 'Edited', doing: 'edits' },
  Bash: { done: 'Ran', doing: 'runs' },
  Grep: { done: 'Searched', doing: 'searches' },
  Glob: { done: 'Listed', doing: 'lists' },
  WebFetch: { done: 'Fetched', doing: 'fetches' },
  WebSearch: { done: 'Searched the web for', doing: 'searches the web for' },
  Task: { done: 'Delegated', doing: 'delegates' },
  Agent: { done: 'Delegated', doing: 'delegates' },
};

const MAX_TARGET = 80;

function field(input: unknown, key: string): string | null {
  const value = (input as Record<string, unknown> | null)?.[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function shorten(text: string): string {
  const line = text.split('\n')[0]!.trim();
  return line.length > MAX_TARGET ? `${line.slice(0, MAX_TARGET - 1)}…` : line;
}

function fileName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

function pathOf(input: unknown): string | null {
  return field(input, 'file_path') ?? field(input, 'notebook_path');
}

function textOf(input: unknown): string | null {
  return (
    field(input, 'command') ??
    field(input, 'pattern') ??
    field(input, 'url') ??
    field(input, 'query') ??
    field(input, 'description')
  );
}

// What a call acts on, in a few words: a file name, a command, a pattern.
export function toolTarget(input: unknown): string | null {
  const path = pathOf(input);
  if (path) return fileName(path);
  const text = textOf(input);
  return text ? shorten(text) : null;
}

// The same, whole: the full path, every line of the command.
export function toolDetail(input: unknown): string | null {
  return pathOf(input) ?? (textOf(input)?.trim() || null);
}

// MCP tools read as their own name: mcp__rucher__agent_list is agent_list.
function toolName(name: string): string {
  return name.startsWith('mcp__') ? (name.split('__').at(-1) ?? name) : name;
}

export function toolLine(tool: Pick<ToolCall, 'name' | 'input'>): {
  verb: string;
  target: string | null;
} {
  const verb = VERBS[tool.name]?.done ?? toolName(tool.name);
  return { verb, target: toolTarget(tool.input) };
}

// The activity line while a call runs: "runs pnpm test".
export function toolActivity(tool: Pick<ToolCall, 'name' | 'input'>): string {
  const verb = VERBS[tool.name]?.doing ?? `uses ${toolName(tool.name)}`;
  const target = toolTarget(tool.input);
  return target ? `${verb} ${target}` : verb;
}

// A failed call's whole output.
export function failureDetail(output: unknown): string | null {
  const text =
    typeof output === 'string'
      ? output
      : Array.isArray(output)
        ? output
            .map((block) => (typeof block === 'string' ? block : field(block, 'text')))
            .filter((part): part is string => part !== null)
            .join('\n')
        : null;
  return text?.trim() || null;
}

// Its first line: "2 tests failed".
export function failureText(output: unknown): string | null {
  const line = failureDetail(output)?.split('\n')[0];
  return line ? shorten(line) : null;
}

const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SEGMENTS = 3;

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// A stretch of calls in a few words: "Edited 3 files, explored 8 files, 7 searches +2". A file
// counts once, as edited when it was also read; the segments come in order of first appearance.
export function workSummary(tools: Pick<ToolCall, 'id' | 'name' | 'input'>[]): string {
  const edited = new Set<string>();
  const explored = new Set<string>();
  const counts = new Map<string, number>();
  const order: string[] = [];
  const touch = (segment: string): void => {
    if (!order.includes(segment)) order.push(segment);
  };
  for (const tool of tools) {
    const path = pathOf(tool.input) ?? `#${tool.id}`;
    if (EDITS.has(tool.name)) {
      edited.add(path);
      touch('edited');
    } else if (tool.name === 'Read') {
      explored.add(path);
      touch('explored');
    } else {
      const segment =
        tool.name === 'Grep' || tool.name === 'Glob'
          ? 'searches'
          : tool.name === 'Bash'
            ? 'commands'
            : tool.name === 'WebSearch'
              ? 'web searches'
              : tool.name === 'WebFetch'
                ? 'pages'
                : tool.name === 'Task' || tool.name === 'Agent'
                  ? 'agents'
                  : tool.name.startsWith('mcp__rucher__')
                    ? 'carnet'
                    : `used ${toolName(tool.name)}`;
      touch(segment);
      counts.set(segment, (counts.get(segment) ?? 0) + 1);
    }
  }
  for (const path of edited) explored.delete(path);
  const phrases = order.flatMap((segment): string[] => {
    const n = counts.get(segment) ?? 0;
    switch (segment) {
      case 'edited':
        return [`edited ${count(edited.size, 'file')}`];
      case 'explored':
        return explored.size > 0 ? [`explored ${count(explored.size, 'file')}`] : [];
      case 'searches':
        return [count(n, 'search', 'searches')];
      case 'commands':
        return [`ran ${count(n, 'command')}`];
      case 'web searches':
        return [count(n, 'web search', 'web searches')];
      case 'pages':
        return [`fetched ${count(n, 'page')}`];
      case 'agents':
        return [`started ${count(n, 'agent')}`];
      case 'carnet':
        return [count(n, 'Carnet call')];
      default:
        return [segment];
    }
  });
  const shown = phrases.slice(0, SEGMENTS).join(', ');
  const rest = phrases.length - SEGMENTS;
  const line = rest > 0 ? `${shown} +${rest}` : shown;
  return line.charAt(0).toUpperCase() + line.slice(1);
}
