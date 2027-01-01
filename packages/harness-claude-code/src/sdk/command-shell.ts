import { join } from 'node:path';
import { shellQuote } from '@rucher/core';
import type { CommandChannel } from '@rucher/protocol';
import { chmod, exists, writeFileAtomic } from '@rucher/system';

const KNOWN_SHELL = /(?:bash|zsh)$/;

// Claude Code's own choice, made here so that the wrapper runs a command in the shell it was
// written for.
function shellOf(env: NodeJS.ProcessEnv): string | undefined {
  const named = [env.CLAUDE_CODE_SHELL, env.SHELL];
  const usual = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'].flatMap((folder) => [
    join(folder, 'zsh'),
    join(folder, 'bash'),
  ]);
  return [...named, ...usual].find((path) => path && KNOWN_SHELL.test(path) && exists(path));
}

// A prefix of the user's own, quoted as Claude Code does: options may follow the program.
function quotedPrefix(prefix: string): string {
  const options = prefix.lastIndexOf(' -');
  if (options <= 0) return shellQuote(prefix);
  return `${shellQuote(prefix.slice(0, options))} ${prefix.slice(options + 1)}`;
}

function script(shell: string, { notes, rucher }: CommandChannel, prefix?: string): string {
  // $1 is the whole command line Claude Code would have run.
  const alone = (runs: string) =>
    prefix ? `/bin/sh -c ${shellQuote(`${quotedPrefix(prefix)} "$1"`)} sh "$1"` : `${runs} -c "$1"`;
  const command = alone(shellQuote(shell));
  return `#!/bin/sh
# Claude Code runs every command and hook through this file.
if [ -n "$CLAUDE_PROJECT_DIR" ]; then exec ${alone('/bin/sh')}; fi
# Nobody types into a command: one that reads its input would wait for ever.
exec </dev/null
for note in ${shellQuote(notes)}/*; do
  [ -e "$note" ] || break
  exec ${rucher.map(shellQuote).join(' ')} run --noted -- ${command}
done
exec ${command}
`;
}

/**
 * Has Claude Code start its commands through a file that lets those noted by the hook reserve
 * their points: `rucher run` was taken out for its rules, so nothing in the command says it.
 */
export function commandShell(
  channel: CommandChannel,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const shell = process.platform === 'win32' ? undefined : shellOf(env);
  if (!shell) return {};
  const path = join(channel.directory, 'claude-code-shell');
  writeFileAtomic(path, script(shell, channel, env.CLAUDE_CODE_SHELL_PREFIX));
  chmod(path, 0o700);
  return { CLAUDE_CODE_SHELL_PREFIX: path, CLAUDE_CODE_SHELL: shell };
}
