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

// What a call acts on, in a few words: a file name, a command, a pattern.
export function toolTarget(input: unknown): string | null {
  const path = field(input, 'file_path') ?? field(input, 'notebook_path');
  if (path) return fileName(path);
  const text =
    field(input, 'command') ??
    field(input, 'pattern') ??
    field(input, 'url') ??
    field(input, 'query') ??
    field(input, 'description');
  return text ? shorten(text) : null;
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

// The first line of a failed call's output: "2 tests failed".
export function failureText(output: unknown): string | null {
  const text =
    typeof output === 'string'
      ? output
      : Array.isArray(output)
        ? output
            .map((block) => (typeof block === 'string' ? block : field(block, 'text')))
            .filter((part): part is string => part !== null)
            .join('\n')
        : null;
  if (!text) return null;
  const line = text.split('\n').find((part) => part.trim() !== '');
  return line ? shorten(line) : null;
}
