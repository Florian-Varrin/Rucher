import type { Command } from './commands.ts';

// What an argument names, for the composer to complete it.
export type SlashParam = 'kind' | 'agent' | 'action';

export interface Slash<Host> {
  name: string;
  // The arguments as the popup shows them; without it, the command takes none.
  args?: string;
  explain: string;
  params?: readonly SlashParam[];
  // Why it could not run, or nothing. Without it, the command's own `run`.
  run?: (host: Host, args: string) => Promise<string | null> | string | null;
  // The chat reads the arguments itself.
  routed?: boolean;
}

// A command of the registry as the composer offers it now.
export interface SlashCommand {
  name: string;
  args: string | null;
  explain: string;
  params: readonly SlashParam[];
  available: boolean;
  routed: boolean;
  run(args: string): Promise<string | null>;
}

export function slashCommands<Host>(
  commands: readonly Command<Host>[],
  host: Host,
): SlashCommand[] {
  return commands.flatMap((command) => {
    const { slash } = command;
    if (!slash) return [];
    return [
      {
        name: slash.name,
        args: slash.args ?? null,
        explain: slash.explain,
        params: slash.params ?? [],
        available: command.when?.(host) ?? true,
        routed: slash.routed === true,
        async run(args: string) {
          if (slash.run) return slash.run(host, args);
          command.run(host);
          return null;
        },
      },
    ];
  });
}

export type SlashCall =
  | { type: 'run'; command: SlashCommand; args: string }
  | { type: 'notice'; text: string };

// The Rucher command a message calls; null: a message, or a command of the harness.
export function slashCall(input: string, commands: readonly SlashCommand[]): SlashCall | null {
  const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  const command = match && commands.find((item) => item.name === match[1]);
  if (!command) return null;
  if (!command.available) {
    return { type: 'notice', text: `/${command.name} is not available now.` };
  }
  const args = (match[2] ?? '').trim();
  if (args && command.args === null) {
    return { type: 'notice', text: `/${command.name} takes no argument.` };
  }
  return { type: 'run', command, args };
}
