import type { ToolAct } from '@rucher/protocol';
import { toolsFor, type ToolDefinition } from '../mcp/tools.ts';

const ARGS_MAX_CHARACTERS = 120;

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

let tools: Map<string, ToolDefinition> | undefined;

function rucherArgs(input: Record<string, unknown>): string | undefined {
  const parts = ARGUMENT_FIELDS.flatMap((field) => {
    const value = input[field];
    if (value === true) return [field];
    if (Array.isArray(value)) return [value.join(', ')];
    return typeof value === 'string' || typeof value === 'number' ? [String(value)] : [];
  });
  if (parts.length === 0) return undefined;
  const flat = parts
    .join(' · ')
    .replace(/[ \t\r\n]+/g, ' ')
    .replace(/^ | $/g, '');
  return flat.length > ARGS_MAX_CHARACTERS ? `${flat.slice(0, ARGS_MAX_CHARACTERS - 1)}…` : flat;
}

// The words of a call to a Rucher tool; undefined when Rucher has no tool of that name.
export function describeRucherCall(
  name: string,
  input: unknown,
): { act: ToolAct; args?: string } | undefined {
  tools ??= new Map(
    [...toolsFor('interactive'), ...toolsFor('server')].map((tool) => [tool.name, tool]),
  );
  const own = tools.get(name);
  if (!own) return undefined;
  const fields = (input ?? {}) as Record<string, unknown>;
  const args = rucherArgs(fields);
  return { act: own.act(fields), ...(args === undefined ? {} : { args }) };
}
