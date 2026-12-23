import { mkdirSync } from 'node:fs';
import {
  AGENTS_FILE,
  INSTRUCTIONS_FILE,
  migrateInstructions,
  type Workspace,
  workspaceInterfaces,
} from './workspace/workspace.ts';
import { interfaceById } from './harnesses/registry.ts';
import { notesDirectory, reportsDirectory } from '@rucher/system';

export interface RenderResult {
  runDirectory: string;
  written: string[];
  removed: string[];
  // Changes to the definition itself, for the human to see.
  notices: string[];
}

export interface RunDirectoryRenderOptions {
  env?: NodeJS.ProcessEnv | undefined;
  interface?: string | undefined;
}

export function renderRunDirectory(
  workspace: Workspace,
  options: RunDirectoryRenderOptions = {},
): RenderResult {
  mkdirSync(workspace.runDirectory, { recursive: true });
  mkdirSync(reportsDirectory(workspace), { recursive: true });
  mkdirSync(notesDirectory(workspace), { recursive: true });
  const result: RenderResult = {
    runDirectory: workspace.runDirectory,
    written: [],
    removed: [],
    notices: [],
  };
  if (migrateInstructions(workspace)) {
    result.notices.push(
      `renamed ${INSTRUCTIONS_FILE} to ${AGENTS_FILE} in the definition of ${workspace.name}`,
    );
  }
  const interfaces = options.interface
    ? [interfaceById(options.interface)]
    : workspaceInterfaces(workspace);
  for (const iface of interfaces) {
    const rendered = iface.renderRunDirectory(workspace);
    result.written.push(...rendered.written);
    result.removed.push(...rendered.removed);
  }
  return result;
}
