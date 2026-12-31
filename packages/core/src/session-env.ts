import { COMMAND_MARK } from '@rucher/system';
import { COMMAND_CHANNEL } from './command-channel.ts';
import { allInterfaces } from './harnesses/registry.ts';

const RUCHER_SESSION_ENV = [
  'RUCHER_SESSION_ID',
  'RUCHER_SESSION_NAME',
  'RUCHER_PROMPT_VERSION',
  'RUCHER_VERSION',
  'RUCHER_WS',
  COMMAND_CHANNEL,
  COMMAND_MARK,
];

/**
 * The environment without the variables that tie a process to one session: a process that starts
 * sessions of its own must not pass its launcher's down, or its agents would act as that session.
 */
export function withoutSessionEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const dropped = new Set([
    ...RUCHER_SESSION_ENV,
    ...allInterfaces().flatMap((iface) => iface.hooks?.sessionEnv ?? []),
  ]);
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !dropped.has(entry[0]),
    ),
  );
}
