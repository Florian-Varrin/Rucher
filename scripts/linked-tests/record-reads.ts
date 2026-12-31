import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

type Read = (...args: unknown[]) => unknown;

/** Collects the repo paths this process reads; a listed folder ends with `/`, `/**` when deep. */
export function recordReads(root: string): Set<string> {
  const reads = new Set<string>();
  const add = (target: unknown, suffix: string): void => {
    if (target instanceof URL) target = fileURLToPath(target);
    if (typeof target !== 'string') return;
    const path = relative(root, resolve(target)).split(sep).join('/');
    if (path.startsWith('..') || /(^|\/)(node_modules|dist|\.git)(\/|$)/.test(path)) return;
    reads.add(suffix ? `${path || '.'}${suffix}` : path);
  };
  const wrap = (owner: object, names: string[], suffix: (args: unknown[]) => string): void => {
    const functions = owner as Record<string, Read>;
    for (const name of names) {
      functions[name] = new Proxy(functions[name]!, {
        apply(target, self, args) {
          add(args[0], suffix(args));
          return Reflect.apply(target, self, args);
        },
      });
    }
  };
  const file = () => '';
  const folder = (args: unknown[]) =>
    (args[1] as { recursive?: boolean } | undefined)?.recursive ? '/**' : '/';
  wrap(fs, ['readFileSync', 'readFile', 'existsSync', 'statSync', 'copyFileSync'], file);
  wrap(fs.promises, ['readFile', 'stat', 'copyFile'], file);
  wrap(fs, ['readdirSync', 'readdir'], folder);
  wrap(fs.promises, ['readdir'], folder);
  wrap(fs, ['cpSync'], () => '/**');
  wrap(fs.promises, ['cp'], () => '/**');
  syncBuiltinESMExports();
  return reads;
}
