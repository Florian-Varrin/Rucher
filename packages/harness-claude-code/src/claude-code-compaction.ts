import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeConfigFile } from './claude-code-store.ts';

// An estimate: Claude Code's documented default window on 1M models, and what it was seen to keep
// free below a window.
const DEFAULT_WINDOW = 400_000;
const RESERVE = 33_000;
const MINIMUM_WINDOW = 100_000;

function settings(path: string): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// Highest precedence first. Managed settings and launch flags are not looked at.
function settingsFiles(env: NodeJS.ProcessEnv, projectDirectory?: string): string[] {
  const project = projectDirectory ? join(projectDirectory, '.claude') : undefined;
  return [
    ...(project ? [join(project, 'settings.local.json'), join(project, 'settings.json')] : []),
    join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'),
  ];
}

// Claude Code saves a window under the model's canonical name and matches its dated, `[1m]` and
// provider ids to it.
function canonicalModel(id: string): string | undefined {
  return /claude-[a-z0-9-]+/
    .exec(id.toLowerCase())?.[0]
    .replace(/-v\d+$/, '')
    .replace(/-\d{8}$/, '');
}

function modelWindow(
  values: Record<string, unknown>,
  model: string | undefined,
): number | undefined {
  const canonical = model && canonicalModel(model);
  if (!canonical) return undefined;
  const entry = Object.entries(values.modelSettings ?? {}).find(
    ([key]) => canonicalModel(key) === canonical,
  )?.[1] as { autoCompactWindow?: unknown } | undefined;
  return entry?.autoCompactWindow === 'auto'
    ? DEFAULT_WINDOW
    : tokenWindow(entry?.autoCompactWindow);
}

function tokenWindow(value: unknown): number | undefined {
  return typeof value === 'number' && value >= MINIMUM_WINDOW ? value : undefined;
}

// The highest file that sets either one decides; within it, the model's own comes first.
function savedWindow(paths: string[], model: string | undefined): number | undefined {
  for (const path of paths) {
    const values = settings(path);
    const window = modelWindow(values, model) ?? tokenWindow(values.autoCompactWindow);
    if (window !== undefined) return window;
  }
  return undefined;
}

// `200000`, `200k` or `1M`; anything else is ignored, as Claude Code does.
function variableWindow(value: string | undefined): number | undefined {
  const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(value?.trim() ?? '');
  if (!match) return undefined;
  const unit = { '': 1, k: 1_000, m: 1_000_000 }[match[2]!.toLowerCase() as '' | 'k' | 'm'];
  const tokens = Number(match[1]) * unit;
  return tokens > 0 ? Math.max(tokens, MINIMUM_WINDOW) : undefined;
}

export function claudeEstimatedCompactAt(
  window: number,
  env: NodeJS.ProcessEnv,
  projectDirectory?: string,
  model?: string,
): number {
  const configured =
    variableWindow(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) ??
    savedWindow(settingsFiles(env, projectDirectory), model) ??
    DEFAULT_WINDOW;
  return Math.min(window, configured) - RESERVE;
}

const isOn = (value: string | undefined) =>
  !!value && !['0', 'false'].includes(value.toLowerCase());

export function claudeAutoCompactOff(env: NodeJS.ProcessEnv, projectDirectory?: string): boolean {
  if (isOn(env.DISABLE_AUTO_COMPACT) || isOn(env.DISABLE_COMPACT)) return true;
  const paths = [...settingsFiles(env, projectDirectory), claudeConfigFile(env)];
  for (const path of paths) {
    const enabled = settings(path).autoCompactEnabled;
    if (typeof enabled === 'boolean') return !enabled;
  }
  return false;
}
