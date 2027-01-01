import { keysPath, keysText, parseKeys } from '@rucher/config';
import { RucherError } from '@rucher/protocol';
import {
  chmod,
  exists,
  lstat,
  readFile,
  realPath,
  removeFile,
  rucherPaths,
  stat,
  writeFileAtomic,
} from '@rucher/system';
import { globalConfigProblem } from './config-store.ts';
import { resolvedConfig } from './config.ts';

export const KEY_IDS = ['cloudflare', 'typesafe'] as const;
export type KeyId = (typeof KEY_IDS)[number];

const DEFAULT_ENV: Record<KeyId, string> = {
  cloudflare: 'CF_API_TOKEN',
  typesafe: 'TYPESAFE_API_KEY',
};

const FILE_MODE = 0o600;

function pathOf(env: NodeJS.ProcessEnv): string {
  return keysPath(rucherPaths(env).config);
}

function known(id: string): KeyId {
  if ((KEY_IDS as readonly string[]).includes(id)) return id as KeyId;
  throw new RucherError('CONFIG_INVALID', `No key ${id}`);
}

function tighten(path: string): void {
  const info = stat(path);
  if (info && (info.mode & 0o777) !== FILE_MODE) chmod(path, FILE_MODE);
}

function readStored(env: NodeJS.ProcessEnv): Map<string, string> {
  const path = pathOf(env);
  if (!exists(path)) return new Map();
  tighten(path);
  const text = readFile(exists(path) ? realPath(path) : path);
  try {
    return parseKeys(JSON.parse(text) as unknown, 'keys.json');
  } catch (error) {
    if (error instanceof RucherError) throw error;
    throw new RucherError('CONFIG_INVALID', 'keys.json: invalid JSON');
  }
}

function writeStored(env: NodeJS.ProcessEnv, keys: Map<string, string>): void {
  const path = pathOf(env);
  if (keys.size === 0) {
    if (exists(path)) removeFile(realPath(path));
    return;
  }
  try {
    if (lstat(path).isSymbolicLink() && !exists(path)) {
      throw new RucherError('CONFIG_INVALID', `${path}: the link has no target`);
    }
  } catch (error) {
    if (error instanceof RucherError) throw error;
  }
  const target = exists(path) ? realPath(path) : path;
  writeFileAtomic(target, keysText(keys), FILE_MODE);
}

function configToken(env: NodeJS.ProcessEnv, id: KeyId): string | undefined {
  try {
    const token = resolvedConfig(env, null, { strict: false }).values.get(`providers.${id}.token`);
    return typeof token === 'string' ? token : undefined;
  } catch {
    return undefined;
  }
}

/** The environment variable a provider's key comes from, if it does. Never the value. */
export function keyVariable(env: NodeJS.ProcessEnv, id: string): string | null {
  const key = known(id);
  const token = configToken(env, key);
  if (token?.startsWith('env:')) return token.slice(4);
  // A broken keys.json must stay visible: do not switch the row to the default variable.
  if (keysProblem(env)) return null;
  if (readStoredSafe(env).has(key)) return null;
  const fallback = DEFAULT_ENV[key];
  return env[fallback] ? fallback : null;
}

function readStoredSafe(env: NodeJS.ProcessEnv): Map<string, string> {
  try {
    return readStored(env);
  } catch {
    return new Map();
  }
}

export function keySet(env: NodeJS.ProcessEnv, id: string): boolean {
  const key = known(id);
  if (keyVariable(env, key)) return !!env[keyVariable(env, key)!];
  return readStoredSafe(env).has(key);
}

export function keysSet(
  env: NodeJS.ProcessEnv,
  params: { id: string; value: string },
): { id: string; set: boolean } {
  const broken = globalConfigProblem(env);
  if (broken) throw new RucherError('CONFIG_INVALID', broken.message);
  const id = known(params.id);
  const variable = keyVariable(env, id);
  if (variable) {
    throw new RucherError(
      'CONFIG_INVALID',
      `${id}: this key comes from ${variable}: Rucher does not copy it`,
    );
  }
  const keys = readStored(env);
  if (params.value === '') keys.delete(id);
  else keys.set(id, params.value);
  writeStored(env, keys);
  return { id, set: params.value !== '' };
}

export function keysReveal(
  env: NodeJS.ProcessEnv,
  params: { id: string },
): { id: string; set: boolean; value: string | null; variable: string | null } {
  const id = known(params.id);
  const variable = keyVariable(env, id);
  if (variable) {
    return { id, set: !!env[variable], value: null, variable };
  }
  const value = readStored(env).get(id) ?? null;
  return { id, set: value !== null, value, variable: null };
}

export function keysProblem(env: NodeJS.ProcessEnv): string | null {
  try {
    readStored(env);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
