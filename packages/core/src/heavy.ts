import { basename } from 'node:path';
import type { HeavyEntry } from '@rucher/config';
import { COMMAND_POINTS } from './points.ts';
import {
  isPlainProgram,
  misleadsRun,
  RUN_UNREAD,
  type ShellCommand,
  shellCommands,
  withoutRun,
} from './shell.ts';
import { shellQuote } from './workspace/undo.ts';

export type { HeavyEntry };

const RUN = 'rucher run -- ';
// Words of the shell itself, which no program answers to.
const SHELL_WORDS = /^(?:(?:command|builtin|exec|time)\s+)+/;

function matches({ command }: HeavyEntry, { words }: ShellCommand): boolean {
  const source = command
    .trim()
    .split(/\s+/)
    .join(' ')
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*');
  const pattern = new RegExp(`^${source}$`, 's');
  const [first, ...rest] = words.map(({ text }) => text);
  return [first!, basename(first!)].some((name) => pattern.test([name, ...rest].join(' ')));
}

/** The points a command reserves: the most any of the entries that name it asks for. */
export function commandPoints(command: string, heavy: readonly HeavyEntry[]): number {
  const commands = shellCommands(command, undefined);
  const named = heavy.filter((entry) => commands.some((one) => matches(entry, one)));
  if (named.length === 0) return COMMAND_POINTS;
  return Math.max(...named.map(({ points = COMMAND_POINTS }) => points));
}

/** The same text with `rucher run` put before the heavy command it holds, when one runs without. */
export function reservedForm(command: string, heavy: readonly HeavyEntry[]): string | undefined {
  const bare = shellCommands(command, undefined).find(
    (one) => !one.reserved && heavy.some((entry) => matches(entry, one)),
  );
  if (!bare) return undefined;
  const rest = command.slice(bare.start);
  const shellWords = SHELL_WORDS.exec(rest)?.[0].length ?? 0;
  const evaluated = /^(?:eval\s|-)/.test(rest.slice(shellWords));
  if (evaluated || !isPlainProgram(bare.words[0])) return `${RUN}bash -c ${shellQuote(command)}`;
  const at = bare.start + shellWords;
  return command.slice(0, at) + RUN + command.slice(at);
}

/** Why a command is refused for how it uses, or should use, `rucher run`. */
export function runRefusal(
  command: string,
  heavy: readonly HeavyEntry[],
): { rule: 'run-unread' | 'heavy-command'; reason: string } | undefined {
  if ('unread' in withoutRun(command)) {
    return {
      rule: 'run-unread',
      reason: RUN_UNREAD,
    };
  }
  if (misleadsRun(command)) {
    return {
      rule: 'run-unread',
      reason:
        '`RUCHER_COMMAND_MARK` and `RUCHER_COMMAND_CHANNEL` are set by Rucher: run the command without touching them.',
    };
  }
  const form = reservedForm(command, heavy);
  if (form === undefined) return undefined;
  return {
    rule: 'heavy-command',
    reason: `This is a heavy command, which reserves its points before it runs. Run it in the background, exactly as: ${form}`,
  };
}
