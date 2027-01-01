import { RucherError } from '@rucher/protocol';
import { join } from 'node:path';

export const KEYS_FILE = 'keys.json';

export function keysPath(userFolder: string): string {
  return join(userFolder, KEYS_FILE);
}

const KEY_ID = /^[a-z0-9-]+$/;

/** Provider id to secret. Errors name the file and the id, never the secret. */
export function parseKeys(value: unknown, origin: string): Map<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new RucherError('CONFIG_INVALID', `${origin}: an object of keys`);
  }
  const keys = new Map<string, string>();
  for (const [id, secret] of Object.entries(value as Record<string, unknown>)) {
    if (!KEY_ID.test(id) || typeof secret !== 'string' || secret.length === 0) {
      throw new RucherError('CONFIG_INVALID', `${origin}: ${id} is not a key`);
    }
    keys.set(id, secret);
  }
  return keys;
}

export function keysText(keys: ReadonlyMap<string, string>): string {
  return `${JSON.stringify(Object.fromEntries(keys), null, 2)}\n`;
}
