import { absolute, inside, type ToolCall } from './guard.ts';

// Level 1 of the decision journal: what a server runner may do without asking a client, among the
// calls the guard let through.
export const PERMISSION_RULES = ['read-only-tool', 'rucher-tool', 'own-root'] as const;
export type PermissionRule = (typeof PERMISSION_RULES)[number];

export const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
// The Carnet tools: the server checks each call against the caller's token.
export const RUCHER_TOOL_PREFIX = 'mcp__rucher__';
const FILE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);

/** The writable roots an agent's row gives it; a main has none. */
export interface OwnPlaces {
  roots: readonly string[];
}

export function permissionRule(call: ToolCall, own: OwnPlaces): PermissionRule | undefined {
  if (READ_ONLY_TOOLS.has(call.tool)) return 'read-only-tool';
  if (call.tool.startsWith(RUCHER_TOOL_PREFIX)) return 'rucher-tool';
  if (!FILE_TOOLS.has(call.tool) || !call.filePath) return undefined;
  const path = absolute(call.filePath, call.cwd);
  return own.roots.some((root) => inside(path, root)) ? 'own-root' : undefined;
}
