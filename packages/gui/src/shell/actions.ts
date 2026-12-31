import { type Command, keysOf } from './commands.ts';
import { fuzzy } from './fuzzy.ts';

export interface Value {
  // What is written in the line.
  value: string;
  // What is shown, when it differs.
  label?: string;
  detail?: string;
}

export interface Param<Host> {
  name: string;
  required?: boolean;
  // `before`: the arguments already written.
  values?: (host: Host, before: readonly string[]) => Value[] | Promise<Value[]>;
  // The values are found by their own name, without the action's.
  searched?: boolean;
}

export type Action<Host> = Command<Host> & { namespace: string; name: string; explain: string };

export interface Preset {
  name: string;
  detail: string;
  // Why it cannot be launched.
  refusal?: string;
  // Listed nowhere, only refused when typed.
  off?: boolean;
}

// What both ways in need to offer and run the actions.
export interface Registry<Host> {
  commands: readonly Command<Host>[];
  host: Host;
  presets?: {
    list: readonly Preset[];
    // Once the read in flight is over, trying once more when it failed: whether the list is known.
    ready?: () => Promise<boolean>;
    // Why it was not launched, or null.
    launch: (name: string, mission: string, message?: string) => Promise<string | null>;
  };
}

// The presets a list shows for what is typed: by their start, or by the whole name once written.
export function listedPresets(presets: readonly Preset[], word: string, whole = false): Preset[] {
  const needle = word.toLowerCase();
  return presets.filter(
    ({ name, off }) => !off && (whole ? name === needle : name.startsWith(needle)),
  );
}

export const needsMission = (name: string): string =>
  `/${name} needs a mission: /${name} <mission>.`;

export function actionsOf<Host>(commands: readonly Command<Host>[]): Action<Host>[] {
  return commands.filter((command): command is Action<Host> => command.namespace !== undefined);
}

// Each command with the arguments it takes now.
export function offered<Host>(commands: readonly Command<Host>[], host: Host): Command<Host>[] {
  return commands.map((command) => {
    if (!command.paramsFor) return command;
    const { params: _params, ...rest } = command;
    const params = command.paramsFor(host);
    return params ? { ...rest, params } : rest;
  });
}

export const fullName = (action: { namespace: string; name: string }): string =>
  `${action.namespace}:${action.name}`;

export function namespacesOf<Host>(commands: readonly Command<Host>[]): string[] {
  return [...new Set(actionsOf(commands).map((action) => action.namespace))];
}

export function available<Host>(command: Command<Host>, host: Host): boolean {
  return command.when?.(host) ?? true;
}

export function usage<Host>(action: Action<Host>): string {
  return (action.params ?? [])
    .map(({ name, required }) => (required ? `<${name}>` : `[${name}]`))
    .join(' ');
}

export type ParsedAction<Host> =
  | { type: 'action'; action: Action<Host>; args: string }
  | {
      type: 'namespace';
      namespace: string;
      // The line's first word.
      word: string;
      // The action meant by writing `namespace name`.
      spaced?: { action: Action<Host>; args: string };
    };

const FIRST_WORD = /^(\S+)(?:\s+([\s\S]*))?$/;

// The action a line names, with or without its `/`; a namespace without one; or nothing.
export function parseAction<Host>(
  text: string,
  commands: readonly Command<Host>[],
): ParsedAction<Host> | null {
  const [, first, rest = ''] = FIRST_WORD.exec(text.trim().replace(/^\//, '')) ?? [];
  if (!first) return null;
  const actions = actionsOf(commands);
  const replacing = actions.find((action) => action.replaces?.includes(first));
  if (replacing) return { type: 'action', action: replacing, args: rest };
  const colon = first.indexOf(':');
  const namespace = colon < 0 ? first : first.slice(0, colon);
  const own = actions.filter((action) => action.namespace === namespace);
  if (own.length === 0) return null;
  if (colon >= 0) {
    const action = own.find((item) => fullName(item) === first);
    return action
      ? { type: 'action', action, args: rest }
      : { type: 'namespace', namespace, word: first };
  }
  const [, name, args = ''] = FIRST_WORD.exec(rest) ?? [];
  const meant = own.find((item) => item.name === name);
  return {
    type: 'namespace',
    namespace,
    word: first,
    ...(meant && { spaced: { action: meant, args } }),
  };
}

const words = (args: string): string[] => args.split(/\s+/).filter(Boolean);

export function missingParam<Host>(action: Action<Host>, args: string): Param<Host> | undefined {
  const count = words(args).length;
  return action.params?.find((param, index) => param.required && count <= index);
}

export function nothingToOffer<Host>(action: Action<Host>, param: Param<Host>): string {
  return action.why ?? `No ${param.name} to choose.`;
}

export function unavailable<Host>(action: Action<Host>): string {
  return action.why ?? `/${fullName(action)} is not available now.`;
}

export type ActionCall<Host> =
  | { type: 'run'; action: Action<Host>; args: string }
  | { type: 'missing'; action: Action<Host>; args: string; param: Param<Host> }
  | { type: 'notice'; text: string }
  | { type: 'preset'; name: string; mission: string }
  // Not one of ours as written: the harness may have a command called `name`.
  | { type: 'replaced'; name: string; text: string };

// What sending `/…` does; null: a message, or a command of the harness.
export function actionCall<Host>(
  input: string,
  commands: readonly Command<Host>[],
  host: Host,
  presets: readonly Preset[] = [],
): ActionCall<Host> | null {
  const line = input.trim();
  if (!line.startsWith('/')) return null;
  const parsed = parseAction(line, commands);
  if (!parsed) {
    const [, name, rest = ''] = FIRST_WORD.exec(line.slice(1)) ?? [];
    const preset = presets.find((each) => each.name === name);
    if (preset) {
      if (preset.refusal) return { type: 'replaced', name: preset.name, text: preset.refusal };
      const mission = rest.trim();
      return mission
        ? { type: 'preset', name: preset.name, mission }
        : { type: 'notice', text: needsMission(preset.name) };
    }
    const now = actionsOf(commands).find((action) => name && action.was?.includes(name));
    return now
      ? { type: 'replaced', name: name!, text: `/${name} is now /${fullName(now)}.` }
      : null;
  }
  if (parsed.type === 'namespace') {
    const { namespace, word, spaced } = parsed;
    if (spaced) {
      const { name } = spaced.action;
      const text = `/${namespace} ${name} is now /${fullName(spaced.action)}.`;
      return { type: 'replaced', name: word, text };
    }
    const names = actionsOf(commands)
      .filter((action) => action.namespace === namespace && available(action, host))
      .map((action) => `/${fullName(action)}`);
    const offered = names.length > 0 ? names.join(', ') : 'none available now';
    return { type: 'replaced', name: word, text: `/${namespace} takes an action: ${offered}.` };
  }
  const { action } = parsed;
  const args = parsed.args.trim();
  if (!available(action, host)) return { type: 'notice', text: unavailable(action) };
  if (args && !action.params) {
    return { type: 'notice', text: `/${fullName(action)} takes no argument.` };
  }
  const param = missingParam(action, args);
  return param ? { type: 'missing', action, args, param } : { type: 'run', action, args };
}

// Why it could not run, or null.
export async function runAction<Host>(
  command: Command<Host>,
  host: Host,
  args = '',
): Promise<string | null> {
  try {
    return (await command.run(host, args)) || null;
  } catch (error) {
    return (error as Error).message;
  }
}

// The names that are the word first, then those that start with it, then those that contain it.
export function ranked<T>(items: readonly T[], nameOf: (item: T) => string, word: string): T[] {
  const needle = word.toLowerCase();
  const names = items.map((item) => ({ item, name: nameOf(item).toLowerCase() }));
  return [
    ...names.filter(({ name }) => name === needle),
    ...names.filter(({ name }) => name !== needle && name.startsWith(needle)),
    ...names.filter(({ name }) => !name.startsWith(needle) && name.includes(needle)),
  ].map(({ item }) => item);
}

export interface ActionRow<Host> {
  kind: 'namespace' | 'action' | 'value';
  label: string;
  detail: string;
  // The whole line once the row is taken, without the `/`.
  text: string;
  // The argument a value row chooses.
  value?: string;
  // For an argument of a named action: what replaces the word being typed.
  word?: string;
  keys?: string | undefined;
  action?: Action<Host>;
  // It cannot run before something else is written or chosen.
  more: boolean;
}

function actionRow<Host>(action: Action<Host>): ActionRow<Host> {
  return {
    kind: 'action',
    label: fullName(action),
    detail: [usage(action), action.explain].filter(Boolean).join(' · '),
    text: `${fullName(action)}${action.params ? ' ' : ''}`,
    keys: keysOf(action),
    action,
    more: action.params?.some((param) => param.required) === true,
  };
}

const starts = (text: string, word: string): boolean =>
  text.split(/\W+/).some((each) => each.toLowerCase().startsWith(word));

// Exact name, start of the namespace, start of the name, a word of the description.
function rank<Host>(action: Action<Host>, word: string): number | null {
  const names = [action.name, ...(action.replaces ?? [])];
  if (names.includes(word) || fullName(action) === word) return 0;
  if (action.namespace.startsWith(word)) return 1;
  if (names.some((name) => name.startsWith(word))) return 2;
  return starts(action.explain, word) ? 3 : null;
}

function firstWordRows<Host>(
  actions: readonly Action<Host>[],
  word: string,
  host: Host,
): ActionRow<Host>[] {
  const namespaces = [...new Set(actions.map((action) => action.namespace))]
    .filter((name) => name !== word && name.startsWith(word))
    .map((name): ActionRow<Host> => ({
      kind: 'namespace',
      label: `${name}:`,
      detail: actions
        .filter((action) => action.namespace === name)
        .map((action) => action.name)
        .join(', '),
      text: `${name}:`,
      more: true,
    }));
  if (!word) return namespaces;
  const ranks: ActionRow<Host>[][] = [[], namespaces, [], [], []];
  for (const action of actions) {
    const at = rank(action, word);
    if (at !== null) ranks[[0, 2, 3, 4][at]!]!.push(actionRow(action));
    const [param] = action.params ?? [];
    const values = param?.searched ? param.values?.(host, []) : undefined;
    if (!Array.isArray(values)) continue;
    for (const { value, detail = '' } of values) {
      if (!value.toLowerCase().startsWith(word)) continue;
      const label = `${fullName(action)} ${value}`;
      const text = `${label}${action.params!.length > 1 ? ' ' : ''}`;
      ranks[3]!.push({ kind: 'value', label, detail, text, value, action, more: false });
    }
  }
  return ranks.flat();
}

function valueRows<Host>(
  action: Action<Host>,
  lead: string,
  args: readonly string[],
  host: Host,
): ActionRow<Host>[] | Promise<ActionRow<Host>[]> {
  const index = args.length - 1;
  const param = action.params?.[index];
  if (!param?.values) return [];
  const typed = args[index]!;
  const at = typed.startsWith('@') ? '@' : '';
  const before = args.slice(0, index);
  const next = index + 1 < action.params!.length ? ' ' : '';
  const more = action.params!.slice(index + 1).some((each) => each.required);
  const rows = (values: Value[]): ActionRow<Host>[] =>
    ranked(values, (each) => each.label ?? each.value, typed.slice(at.length)).map(
      ({ value, label, detail = '' }) => {
        const word = `${at}${value}${next}`;
        return {
          kind: 'value',
          label: `${at}${label ?? value}`,
          detail,
          text: [lead, ...before, word].join(' '),
          value: `${at}${value}`,
          word,
          action,
          more,
        };
      },
    );
  const values = param.values(host, before);
  return values instanceof Promise ? values.then(rows) : rows(values);
}

function ownRows<Host>(own: readonly Action<Host>[], typed: string): ActionRow<Host>[] {
  const word = typed.toLowerCase();
  return ranked(own, (action) => action.name, word)
    .concat(own.filter((action) => !action.name.includes(word) && starts(action.explain, word)))
    .map(actionRow);
}

// The rows for a line without its `/`: namespaces and actions, or the values of the argument being
// typed. Only what is possible now. A promise only when the values have to be read.
export function matchActions<Host>(
  text: string,
  commands: readonly Command<Host>[],
  host: Host,
): ActionRow<Host>[] | Promise<ActionRow<Host>[]> {
  const parsed = parseAction(text, commands);
  const named = parsed?.type === 'action' ? parsed : parsed?.spaced;
  // Named whole and not possible: no other action stands in for it.
  if (named && !available(named.action, host)) return [];
  const [first = '', ...rest] = text.replace(/^\//, '').split(/\s+/);
  const actions = actionsOf(commands).filter((action) => available(action, host));
  const replacing = actions.find((action) => action.replaces?.includes(first));
  if (replacing && rest.length > 0) return valueRows(replacing, first, rest, host);
  const colon = first.indexOf(':');
  const namespace = colon < 0 ? first : first.slice(0, colon);
  if (rest.length === 0 && (colon < 0 || !namespacesOf(commands).includes(namespace))) {
    return firstWordRows(actions, first.toLowerCase(), host);
  }
  const own = actions.filter((action) => action.namespace === namespace);
  // The spaced form still finds its rows.
  const [name = '', ...args] = colon < 0 ? rest : [first.slice(colon + 1), ...rest];
  if (args.length === 0) return ownRows(own, name);
  const action = own.find((item) => item.name === name);
  return action ? valueRows(action, fullName(action), args, host) : [];
}

// Then the actions that only have the letters typed. Not for the message field, where a first row
// found this way would take Enter from a command of the harness.
export function matchActionsLoosely<Host>(
  text: string,
  commands: readonly Command<Host>[],
  host: Host,
): ActionRow<Host>[] | Promise<ActionRow<Host>[]> {
  const rows = matchActions(text, commands, host);
  const named = parseAction(text, commands);
  if (!Array.isArray(rows) || named?.type === 'action') return rows;
  const listed = new Set(rows.map((row) => row.action));
  const others = actionsOf(commands).filter(
    (action) =>
      available(action, host) &&
      !listed.has(action) &&
      (!named || action.namespace === named.namespace),
  );
  return rows.concat(fuzzy(others, fullName, text).map(actionRow));
}
