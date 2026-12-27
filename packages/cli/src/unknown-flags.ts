import type { ArgsDef, CommandDef } from 'citty';

// citty ignores a flag no command declares, so a mistyped one silently changes what runs.

interface Flag {
  name: string;
  takesValue: boolean;
  negatable: boolean;
}

export interface UnknownFlag {
  flag: string;
  command: string;
  suggestion?: string | undefined;
}

const camel = (name: string) => name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

async function resolved<T>(value: T | (() => T) | Promise<T> | (() => Promise<T>)): Promise<T> {
  return typeof value === 'function' ? await (value as () => T | Promise<T>)() : await value;
}

async function flagsOf(command: CommandDef): Promise<Map<string, Flag>> {
  const args: ArgsDef = (await resolved(command.args)) ?? {};
  const flags = new Map<string, Flag>();
  for (const [name, definition] of Object.entries(args)) {
    if (definition.type === 'positional') continue;
    const flag = {
      name,
      takesValue: definition.type !== 'boolean',
      negatable: definition.type === 'boolean',
    };
    const aliases = 'alias' in definition ? [definition.alias ?? []].flat() : [];
    for (const word of [name, camel(name), kebab(name), ...aliases]) flags.set(word, flag);
  }
  return flags;
}

function distance(left: string, right: string): number {
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const next = [i];
    for (let j = 1; j <= right.length; j++) {
      const substitution = row[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1);
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, substitution));
    }
    row = next;
  }
  return row[right.length]!;
}

function closest(name: string, flags: Map<string, Flag>): string | undefined {
  const [best] = [...flags.keys()]
    .filter((known) => known.length > 1)
    .map((known) => ({ known, score: distance(name, known) }))
    .sort((left, right) => left.score - right.score);
  return best && best.score <= 2 ? `--${best.known}` : undefined;
}

// The flags of one word, and whether it takes the next word as its value.
function read(word: string, flags: Map<string, Flag>): { unknown?: string; takesNext: boolean } {
  const [spelled = word] = word.split('=');
  const inline = word.includes('=');
  if (spelled.startsWith('--')) {
    const name = spelled.slice(2);
    const flag = flags.get(name);
    if (flag) return { takesNext: flag.takesValue && !inline };
    if (name.startsWith('no-') && flags.get(name.slice(3))?.negatable) return { takesNext: false };
    return { unknown: spelled, takesNext: false };
  }
  // Grouped short flags: the first that takes a value takes the rest of the word.
  for (let index = 1; index < spelled.length; index++) {
    const flag = flags.get(spelled[index]!);
    if (!flag) return { unknown: `-${spelled[index]}`, takesNext: false };
    if (flag.takesValue) return { takesNext: index === word.length - 1 };
  }
  return { takesNext: false };
}

/** The first flag of the command line that its command does not declare, up to `--`. */
export async function unknownFlag(
  main: CommandDef,
  rawArgs: readonly string[],
): Promise<UnknownFlag | undefined> {
  let command = main;
  const path = [(await resolved(main.meta))?.name ?? ''];
  let flags = await flagsOf(command);
  let unknown: string | undefined;
  // Accepted through the default subcommand only: a named one is not given it.
  let inherited: string | undefined;
  for (let index = 0; index < rawArgs.length && !unknown; index++) {
    const word = rawArgs[index]!;
    if (word === '--') break;
    const subCommands = await resolved(command.subCommands);
    if (word.startsWith('-') && word !== '-') {
      // A command's default subcommand is given the flags written before any name.
      const byDefault = await resolved(command.default);
      const fallback = byDefault ? subCommands?.[byDefault] : undefined;
      const known = fallback
        ? new Map([...flags, ...(await flagsOf(await resolved(fallback)))])
        : flags;
      const result = read(word, known);
      if (result.unknown) {
        unknown = result.unknown;
        flags = known;
      } else if (read(word, flags).unknown) {
        inherited ??= word.split('=')[0];
      }
      if (result.takesNext) index++;
      continue;
    }
    const sub = subCommands?.[word];
    if (!sub) continue;
    if (inherited) {
      unknown = inherited;
      break;
    }
    command = await resolved(sub);
    path.push(word);
    flags = await flagsOf(command);
  }
  if (!unknown) return undefined;
  return {
    flag: unknown,
    command: path.join(' '),
    suggestion: closest(unknown.replace(/^-+/, ''), flags),
  };
}

export async function refuseUnknownFlags(
  main: CommandDef,
  rawArgs: readonly string[],
): Promise<string | undefined> {
  // citty answers these itself.
  if (rawArgs.includes('--help') || rawArgs.includes('-h')) return undefined;
  if (rawArgs.length === 1 && ['--version', '-v'].includes(rawArgs[0]!)) return undefined;
  const found = await unknownFlag(main, rawArgs);
  if (!found) return undefined;
  const hint = found.suggestion
    ? `did you mean ${found.suggestion}?`
    : `see \`${found.command} --help\``;
  return `error: unknown flag ${found.flag} for ${found.command}\n  ${hint}\n`;
}
