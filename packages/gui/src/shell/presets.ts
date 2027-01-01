import { type Client, ERROR_CODES, type MethodResult, ProtocolError } from '@rucher/protocol';
import { reactive } from 'vue';
import type { Desk } from '../desk/store.ts';
import { actionsOf, fullName, type Preset } from './actions.ts';
import type { Command } from './commands.ts';
import { type Notice, showLaunched } from './notice.ts';

export type PresetsListed = MethodResult<'presets.list'>;

const OFF = 'Presets launch in a server session.';
const UNANSWERED =
  'No answer from the server: the agent may have been launched, look at the jobs before trying again.';

// Why `/name` cannot mean a preset, or null.
function taken<Host>(name: string, commands: readonly Command<Host>[]): string | null {
  const actions = actionsOf(commands);
  const replacing = actions.find((action) => action.replaces?.includes(name));
  if (replacing) return `/${name} runs /${fullName(replacing)}`;
  return actions.some((action) => action.namespace === name)
    ? `${name}: names a group of actions`
    : null;
}

type Problem = PresetsListed['problems'][number];

const nameOf = ({ name, path, layer }: Problem): string =>
  name ?? path?.split(/[\\/]/).pop()?.replace(/\.md$/, '') ?? `${layer} presets`;

/** What the lists offer and `/name` means, a preset that cannot be launched with its reason. */
export function presetsOf<Host>(
  listed: PresetsListed | null,
  commands: readonly Command<Host>[],
  served: boolean,
): Preset[] {
  if (!listed) return [];
  const rows = new Map(listed.presets.map((row) => [row.name, row]));
  const names = new Set([...rows.keys(), ...listed.problems.map(nameOf)]);
  return [...names].sort().map((name): Preset => {
    const row = rows.get(name);
    const why = taken(name, commands);
    const problems = listed.problems.filter((problem) => nameOf(problem) === name);
    let refusal: string | undefined;
    if (why) refusal = `Preset ${name} is not offered: ${why}. Rename the preset.`;
    else if (!row?.valid || problems.length > 0) {
      const said = problems.map(({ path, message }) => (path ? `${message} (${path})` : message));
      refusal = `Preset ${name} cannot be launched: ${said.join('; ') || 'it does not resolve'}`;
    }
    const detail = ['<mission>', row?.kind, row?.mode, row?.run?.model].filter(Boolean).join(' · ');
    if (!served) return { name, detail, refusal: OFF, off: true };
    return refusal ? { name, detail: refusal, refusal } : { name, detail };
  });
}

/** The presets of the workspace in view, read again when its files or the connection change. */
export function createPresets() {
  const state = reactive<{ workspace: string | null; listed: PresetsListed | null }>({
    workspace: null,
    listed: null,
  });
  let client: Client | undefined;
  let asked = 0;
  let reading = Promise.resolve();

  function read(): Promise<void> {
    reading = fetch();
    return reading;
  }

  async function fetch(): Promise<void> {
    const ask = ++asked;
    if (!client) return;
    const { workspace } = state;
    try {
      const listed = await client.request('presets.list', workspace ? { workspace } : {});
      if (ask === asked) state.listed = listed;
    } catch (error) {
      console.error(error);
    }
  }

  return {
    state,
    async ready(): Promise<boolean> {
      // A later read may replace the one awaited.
      let awaited;
      do {
        awaited = reading;
        await awaited;
      } while (awaited !== reading);
      if (!state.listed) await read();
      return state.listed !== null;
    },
    attach(connected: Client): void {
      client = connected;
      connected.on('presets.changed', ({ workspace }) => {
        if ((workspace ?? null) === state.workspace) void read();
      });
    },
    load(workspace: string | null): Promise<void> {
      // Another workspace's presets must not be offered meanwhile.
      if (workspace !== state.workspace) state.listed = null;
      state.workspace = workspace;
      return read();
    },
  };
}

/** Why the server did not launch it, or null. */
export async function launchPreset(
  desk: Pick<Desk, 'request'>,
  notice: Pick<Notice, 'show'>,
  session: string,
  preset: string,
  mission: string,
  message?: string,
): Promise<string | null> {
  try {
    const { agent, warnings } = await desk.request('agent.create', {
      session,
      preset,
      mission,
      typed: mission,
      ...(message === undefined ? {} : { message }),
    });
    showLaunched(notice, agent.name, warnings);
    return null;
  } catch (error) {
    return unanswered(error) ? UNANSWERED : (error as Error).message;
  }
}

// The request left, and the server may have carried it out.
function unanswered(error: unknown): boolean {
  if (!(error instanceof ProtocolError)) return false;
  return (
    error.code === ERROR_CODES.SERVER_UNAVAILABLE ||
    error.message.startsWith('agent.create timed out')
  );
}
