export const REMOVE = Symbol('remove');

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function indentOf(source: string): string | number {
  return /^[ \t]+(?=")/m.exec(source)?.[0] ?? 2;
}

function endingOf(source: string): string {
  return source.endsWith('\n') ? '\n' : '';
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function writeAt(root: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const last = path.at(-1)!;
  let at = root;
  for (const key of path.slice(0, -1)) {
    const next = at[key];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) at[key] = {};
    else at[key] = { ...(next as Record<string, unknown>) };
    at = at[key] as Record<string, unknown>;
  }
  if (value === REMOVE) delete at[last];
  else at[last] = value;
}

function prune(root: Record<string, unknown>, path: readonly string[]): void {
  for (let depth = path.length - 1; depth > 0; depth--) {
    let at: Record<string, unknown> = root;
    for (const key of path.slice(0, depth - 1)) at = at[key] as Record<string, unknown>;
    const key = path[depth - 1]!;
    const child = at[key];
    if (
      child !== null &&
      typeof child === 'object' &&
      !Array.isArray(child) &&
      !Object.keys(child).length
    ) {
      delete at[key];
    } else break;
  }
}

/** Sets or removes one dotted key and keeps every other key of the file. */
export function editJsonKey(source: string, path: readonly string[], value: unknown): string {
  const parsed = JSON.parse(source) as Json;
  const root = asObject(parsed);
  // autonomy: "assist" becomes an object when a detailed key is written beside it.
  if (path[0] === 'autonomy' && typeof root.autonomy === 'string') {
    root.autonomy = { profile: root.autonomy };
  }
  if (path[0] === 'deliver' && typeof root.deliver === 'string') {
    root.deliver = { level: root.deliver, target: 'main' };
  }
  if (path[0] === 'run' && path[1] === 'kinds' && path[2]) {
    const run = asObject(root.run);
    if (path[2] in run && !(path[2] in asObject(run.kinds))) {
      path = ['run', path[2]!];
    }
    root.run = run;
  }
  writeAt(root, path, value);
  if (value === REMOVE) {
    prune(root, path);
    if (path[0] === 'run' && path[1] && path[1] !== 'kinds' && path.length === 2) {
      const kinds = asObject(asObject(root.run).kinds);
      if (path[1] in kinds) {
        delete kinds[path[1]!];
        (root.run as Record<string, unknown>).kinds = kinds;
        prune(root, ['run', 'kinds']);
      }
    }
  }
  return `${JSON.stringify(root, null, indentOf(source))}${endingOf(source) || '\n'}`;
}

export function readJsonKey(source: string, path: readonly string[]): unknown {
  const root = JSON.parse(source) as Record<string, unknown>;
  if (path[0] === 'run' && path[1] === 'kinds' && path[2]) {
    const run = asObject(root.run);
    const kinds = asObject(run.kinds);
    if (path[2] in kinds) return kinds[path[2]!];
    if (path[2] in run) return run[path[2]!];
    return undefined;
  }
  if (path[0] === 'autonomy' && path[1] === 'profile' && typeof root.autonomy === 'string') {
    return root.autonomy;
  }
  if (path[0] === 'deliver' && path.length === 2 && typeof root.deliver === 'string') {
    return path[1] === 'level' ? root.deliver : 'main';
  }
  let at: unknown = root;
  for (const key of path) {
    if (at === null || typeof at !== 'object' || Array.isArray(at) || !(key in at))
      return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}
