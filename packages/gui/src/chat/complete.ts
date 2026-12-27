import type { HarnessCommands } from './store.ts';
import {
  type ActionRow,
  actionsOf,
  fullName,
  listedPresets,
  matchActions,
  namespacesOf,
  parseAction,
  type Preset,
  ranked,
} from '../shell/actions.ts';
import type { Command } from '../shell/commands.ts';
import type { AgentView } from '../desk/status.ts';
import { statusEmoji } from '../desk/status.ts';

export { ranked };

export interface Row {
  // What the row writes in place of what is being typed.
  insert: string;
  label: string;
  detail: string;
  // The heading it goes under, when there are several.
  group?: string;
}

export interface Suggested {
  // Where what the rows replace starts.
  from: number;
  rows: Row[];
  // It is already the first row's: alone, it leaves nothing to complete.
  complete: boolean;
}

export function asTyped(row: Row, from: number, text: string): boolean {
  return row.insert === text.slice(from);
}

export type AgentChoice = Pick<AgentView, 'name' | 'kind' | 'status' | 'actionText'> & {
  // The title of the job it is the orchestrator of.
  leads?: string | undefined;
};

export interface CompletionData<Host = unknown> {
  commands: readonly Command<Host>[];
  host: Host;
  presets?: readonly Preset[];
  // Empty where a message only reaches the main.
  agents: readonly AgentChoice[];
  // The harness's own commands, under its name; null where none can be sent.
  harness?: { name: string; commands: () => Promise<HarnessCommands> } | null;
}

export function agentDetail(agent: AgentChoice): string {
  const kind = agent.leads === undefined ? agent.kind : `${agent.kind} of ${agent.leads}`;
  return [kind, statusEmoji(agent.status), agent.actionText].filter(Boolean).join(' · ');
}

function agentRows(agents: readonly AgentChoice[], word: string): Row[] {
  const leadersFirst = agents.toSorted(
    (left, right) => Number(right.leads !== undefined) - Number(left.leads !== undefined),
  );
  // Also found by its job's title.
  const names = (agent: AgentChoice) => ranked([agent], () => agent.leads ?? '', word).length > 0;
  const byName = ranked(leadersFirst, (agent) => agent.name, word);
  const byJob = word ? leadersFirst.filter((agent) => agent.leads && names(agent)) : [];
  return [...new Set([...byName, ...byJob])].map((agent) => ({
    insert: `@${agent.name} `,
    label: `@${agent.name}`,
    detail: agentDetail(agent),
  }));
}

function suggested(from: number, word: string, rows: Row[]): Suggested | null {
  if (rows.length === 0) return null;
  return { from, rows, complete: word !== '' && rows[0]!.label === word };
}

const DETAIL_MAX = 90;

function firstLine(text: string): string {
  const line = text.trim().split('\n')[0]!;
  return line.length > DETAIL_MAX ? `${line.slice(0, DETAIL_MAX - 1)}…` : line;
}

// A plugin's skill is also found by what follows its colon.
const harnessNames = ({ name, aliases = [] }: HarnessCommands[number]): string[] =>
  [name, name.slice(name.indexOf(':') + 1), ...aliases].map((each) => each.toLowerCase());

function harnessRows(commands: HarnessCommands, word: string): Row[] {
  return commands
    .filter((command) => harnessNames(command).some((name) => name.startsWith(word)))
    .sort(
      (left, right) =>
        Number(harnessNames(right).includes(word)) - Number(harnessNames(left).includes(word)),
    )
    .map(({ name, args, description }) => ({
      insert: `/${name}${args ? ' ' : ''}`,
      label: `/${name}`,
      detail: [args, firstLine(description)].filter(Boolean).join(' · '),
    }));
}

export function harnessName(id: string): string {
  return id
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

interface Group {
  name: string;
  rows: Row[];
}

async function actionSuggestions<Host>(
  text: string,
  data: CompletionData<Host>,
): Promise<Suggested | null> {
  const line = text.slice(1);
  const [head = ''] = line.split(/\s/);
  // `/gui …` is the harness's own line when it has a `gui` command.
  if (head !== line && data.harness && namespacesOf(data.commands).includes(head)) {
    const listed = await data.harness.commands();
    if (listed.some(({ name, aliases }) => name === head || aliases?.includes(head))) return null;
  }
  const found: ActionRow<Host>[] = await matchActions(line, data.commands, data.host);
  const first = found[0];
  // An argument: only its word is replaced, unless the whole line has to be written anew.
  if (first?.word !== undefined) {
    if (parseAction(line, data.commands)?.type === 'namespace') {
      const rows = found.map((row) => ({
        insert: `/${row.text}`,
        label: row.label,
        detail: row.detail,
      }));
      return { from: 0, rows, complete: false };
    }
    const word = line.split(/\s+/).at(-1)!;
    const rows = found.map((row) => ({ insert: row.word!, label: row.label, detail: row.detail }));
    return suggested(text.length - word.length, word, rows);
  }
  const own = found.map((row) => ({
    insert: `/${row.text}`,
    label: `/${row.label}`,
    detail: [row.detail, row.keys].filter(Boolean).join(' · '),
  }));
  const groups: Group[] = [{ name: 'Rucher', rows: own }];
  let typedWhole = false;
  const word = line.toLowerCase();
  const oneWord = !/\s/.test(line);
  const presets = oneWord ? listedPresets(data.presets ?? [], word) : [];
  const usable = presets.filter((preset) => !preset.refusal).map((preset) => preset.name);
  const presetGroup: Group = {
    name: 'Presets',
    rows: presets.map(({ name, detail, refusal }) => ({
      insert: `/${name}${refusal ? '' : ' '}`,
      label: `/${name}`,
      detail,
    })),
  };
  groups.push(presetGroup);
  if (oneWord && data.harness) {
    const hidden = new Set([
      ...actionsOf(data.commands).flatMap((action) => [
        fullName(action),
        ...(action.replaces ?? []),
      ]),
      ...usable,
    ]);
    const listed = (await data.harness.commands()).filter((command) => !hidden.has(command.name));
    const harness = { name: data.harness.name, rows: harnessRows(listed, word) };
    // Enter takes the first row: a harness command typed whole keeps it.
    typedWhole =
      !first?.action?.replaces?.includes(word) &&
      first?.label !== word &&
      listed.some((command) => harnessNames(command).includes(word));
    if (typedWhole) groups.unshift(harness);
    else groups.push(harness);
  }
  // Enter takes a preset typed whole, or else one no action nor harness command goes by the name of.
  const unclaimed = !typedWhole && found.every((row) => row.kind === 'value');
  if (usable.includes(word) || (word && usable.length && unclaimed)) {
    groups.splice(groups.indexOf(presetGroup), 1);
    groups.unshift(presetGroup);
  }
  const filled = groups.filter((group) => group.rows.length > 0);
  const headed = filled.some((group) => group.name !== 'Rucher');
  const rows = filled.flatMap((group) =>
    group.rows.map((row) => (headed ? { ...row, group: group.name } : row)),
  );
  const result = suggested(0, text, rows);
  // A harness name the action replaces runs it as typed.
  if (result && first?.action?.replaces?.includes(word)) result.complete = true;
  return result;
}

// What to suggest for the text before the cursor: `/` and `@` count only where they route the
// message, at its start.
export async function suggest<Host>(
  text: string,
  data: CompletionData<Host>,
): Promise<Suggested | null> {
  const mention = /^@([\w.-]*)$/.exec(text);
  if (mention) {
    if (data.agents.length === 0) return null;
    const word = mention[1]!;
    const all = ranked(['all'], (name) => name, word).map(() => ({
      insert: '@all ',
      label: '@all',
      detail: 'the session and every agent at work',
    }));
    return suggested(0, text, [...agentRows(data.agents, word), ...all]);
  }
  return /^\/(?:[\w:.-]+(?: [^\n]*)?)?$/.test(text) ? actionSuggestions(text, data) : null;
}
