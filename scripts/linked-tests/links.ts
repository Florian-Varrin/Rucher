// For each test file: the functions it ran, by file, and what it read of the repo.
export type Links = Record<string, { ran: Record<string, string[]>; reads: string[] }>;

// For each package folder name, the ones it depends on.
export type Dependencies = Record<string, readonly string[]>;

export type Entry = Links[string];

export interface ScriptCoverage {
  url: string;
  functions: { functionName: string; ranges: { count: number }[] }[];
}

export interface Selection {
  // Test files the record links to the changes.
  tests: string[];
  // Changed files linked by the functions that ran.
  ran: string[];
  unknown: string[];
  // Packages where an unknown file may be used.
  fallback: string[];
}

export function addCoverage(
  into: Record<string, string[]>,
  scripts: readonly ScriptCoverage[],
  root: string,
): void {
  for (const script of scripts) {
    const path = decodeURIComponent(script.url.replace(/^file:\/\//, '').replace(/\?.*$/, ''));
    if (!path.startsWith(`${root}/packages/`)) continue;
    const file = path.slice(root.length + 1);
    if (/\/(node_modules|dist)\//.test(file)) continue;
    // Anonymous functions include module wrappers and export getters, which run on a mere import.
    const ran = script.functions
      .filter((fn) => fn.functionName && fn.ranges[0]!.count > 0)
      .map((fn) => fn.functionName);
    if (ran.length) into[file] = [...new Set([...(into[file] ?? []), ...ran])].sort();
  }
}

// For a run that did not go through every test, which saw only part of what its file reaches.
export function merge(previous: Entry | undefined, next: Entry): Entry {
  if (!previous) return next;
  const union = (a: readonly string[] = [], b: readonly string[] = []) =>
    [...new Set([...a, ...b])].sort();
  const files = union(Object.keys(previous.ran), Object.keys(next.ran));
  return {
    ran: Object.fromEntries(files.map((file) => [file, union(previous.ran[file], next.ran[file])])),
    reads: union(previous.reads, next.reads),
  };
}

// The session a run is started from, which its tests must not see.
export const withoutSession = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !/^(RUCHER_|CLAUDE)/.test(name)));

export const packageOf = (file: string): string | undefined =>
  /^packages\/([^/]+)\//.exec(file)?.[1];

function dependents(name: string, dependencies: Dependencies): Set<string> {
  const found = new Set([name]);
  for (const current of found) {
    for (const [other, needs] of Object.entries(dependencies)) {
      if (needs.includes(current)) found.add(other);
    }
  }
  return found;
}

// Imports can reach these, whoever also reads them as text.
const CODE = /\.([cm]?[jt]sx?|vue|json)$/;

// The entries of `reads` that stand for a file: itself, its folder, the folders above read deeply.
function readAs(file: string): string[] {
  const parts = file.split('/');
  const above = parts.map((_, index) => parts.slice(0, index).join('/') || '.');
  return [file, `${above.at(-1)}/`, ...above.map((folder) => `${folder}/**`)];
}

function index(links: Links, keys: (entry: Links[string]) => string[]): Map<string, string[]> {
  const testsOf = new Map<string, string[]>();
  for (const [test, entry] of Object.entries(links)) {
    for (const key of keys(entry)) {
      const tests = testsOf.get(key);
      if (tests) tests.push(test);
      else testsOf.set(key, [test]);
    }
  }
  return testsOf;
}

export function select(
  changed: readonly string[],
  links: Links,
  dependencies: Dependencies,
  exists: (file: string) => boolean,
): Selection {
  const ran = index(links, (entry) => Object.keys(entry.ran));
  const read = index(links, (entry) => entry.reads);
  const tests = new Set<string>();
  const unknown: string[] = [];
  const fallback = new Set<string>();
  for (const file of changed) {
    const running = ran.get(file) ?? [];
    const reading = readAs(file).flatMap((key) => read.get(key) ?? []);
    for (const test of [...running, ...reading]) tests.add(test);
    if (packageOf(file) && file.endsWith('.test.ts')) tests.add(file);
    else if (!running.length && (CODE.test(file) || !reading.length)) {
      unknown.push(file);
      const name = packageOf(file);
      const reached = name ? dependents(name, dependencies) : Object.keys(dependencies);
      for (const other of reached) fallback.add(other);
    }
  }
  return {
    tests: [...tests].filter(exists).sort(),
    ran: changed.filter((file) => ran.has(file) && !file.endsWith('.test.ts')),
    unknown,
    fallback: [...fallback].filter((name) => name in dependencies).sort(),
  };
}
