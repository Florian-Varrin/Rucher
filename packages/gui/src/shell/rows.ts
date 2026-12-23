import { actionsOf, fullName, runAction, type Value } from './actions.ts';
import { type Command, keysOf, listed } from './commands.ts';

export interface CommandRow {
  id: string;
  label: string;
  keys?: string | undefined;
  confirm?: string | undefined;
  run: () => void;
}

// One flat list of everything that can run without typing: an action whose first argument can be
// chosen has a row for each value.
export function commandRows<Host>(
  commands: readonly Command<Host>[],
  host: Host,
  refused: (why: string) => void,
): CommandRow[] {
  const row = (command: Command<Host>, id: string, label: string, args: string): CommandRow => ({
    id,
    label,
    keys: args ? undefined : keysOf(command),
    confirm: command.confirm,
    run: () => void runAction(command, host, args).then((why) => why && refused(why)),
  });
  const actions = new Set<Command<Host>>(actionsOf(commands));
  return listed(commands, host).flatMap((command) => {
    if (!actions.has(command)) return [row(command, command.id, command.label!, '')];
    const [action] = actionsOf([command]);
    const [first, ...others] = action!.params ?? [];
    const name = fullName(action!);
    const plain = action!.params?.some((param) => param.required)
      ? []
      : [row(command, command.id, name, '')];
    const chosen = first?.searched || (first?.required && !others.some((param) => param.required));
    const values: Value[] | Promise<Value[]> = chosen ? (first!.values?.(host, []) ?? []) : [];
    if (!Array.isArray(values)) return plain;
    return [
      ...plain,
      ...values.map((each) =>
        row(
          command,
          `${command.id}-${each.value}`,
          `${name} ${each.label ?? each.value}`,
          each.value,
        ),
      ),
    ];
  });
}
