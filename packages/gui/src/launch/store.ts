import { reactive } from 'vue';
import type { Client, MethodResult } from '@rucher/protocol';
import {
  createParams,
  emptyForm,
  freshName,
  type KindRow,
  kindWords,
  type LaunchForm,
  launchProblem,
  nameFromTask,
  type Suggestion,
  suggestParams,
  type WorkflowRow,
} from './launch.ts';

const SUGGEST_DELAY_MS = 200;

export interface LauncherState {
  session: string | null;
  kinds: KindRow[];
  workflows: WorkflowRow[];
  // The names of the session's open agents.
  taken: string[];
  form: LaunchForm;
  // Set by a hand edit: the suggestion no longer fills it.
  nameEdited: boolean;
  missionEdited: boolean;
  suggestion: Suggestion | null;
  // The summary line only, until `e`.
  editing: boolean;
  // A change waits for its suggestion: the problems shown may be stale.
  pending: boolean;
  busy: boolean;
  error: string | null;
}

export type LaunchPreset = Partial<
  Pick<LaunchForm, 'task' | 'pick' | 'workflowRun' | 'target' | 'mode'>
>;

export interface Launcher {
  readonly state: LauncherState;
  attach(client: Client): void;
  open(
    session: string,
    workspace: string | null,
    preset?: LaunchPreset,
    taken?: readonly string[],
  ): Promise<void>;
  close(): void;
  setTask(task: string): void;
  setName(name: string): void;
  setMission(mission: string): void;
  // After any other field changed.
  changed(): void;
  problem(): string | null;
  launch(): Promise<MethodResult<'agent.create'> | null>;
  // Has the main prepare the launch card; the request's number, or null when it cannot be made.
  ask(): Promise<number | null>;
}

export function createLauncher(): Launcher {
  const state = reactive<LauncherState>({
    session: null,
    kinds: [],
    workflows: [],
    taken: [],
    form: emptyForm(),
    nameEdited: false,
    missionEdited: false,
    suggestion: null,
    editing: false,
    pending: false,
    busy: false,
    error: null,
  });
  let client: Client | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;

  async function suggest(): Promise<void> {
    const session = state.session;
    const params = session && suggestParams(session, state.form);
    const ask = ++asked;
    if (!client || !params) {
      state.suggestion = null;
      state.pending = false;
      return;
    }
    try {
      const suggestion = await client.request('launch.suggest', params);
      if (ask !== asked || state.session !== session) return;
      state.pending = false;
      state.suggestion = suggestion;
      state.error = null;
      if (!state.missionEdited) state.form.mission = suggestion.mission ?? '';
      if (state.form.repo && !suggestion.repos.includes(state.form.repo)) state.form.repo = null;
    } catch (error) {
      if (ask !== asked) return;
      state.pending = false;
      state.suggestion = null;
      state.error = (error as Error).message;
    }
  }

  function nameFor(task: string): string {
    return freshName(nameFromTask(task, kindWords(state.kinds)), new Set(state.taken));
  }

  function changed(): void {
    clearTimeout(timer);
    state.pending = true;
    timer = setTimeout(() => void suggest(), SUGGEST_DELAY_MS);
  }

  return {
    state,
    attach(connected) {
      client = connected;
    },
    async open(session, workspace, preset = {}, taken = []) {
      clearTimeout(timer);
      // In place: views hold the form.
      Object.assign(state.form, emptyForm(), preset);
      Object.assign(state, {
        session,
        taken: [...taken],
        nameEdited: false,
        missionEdited: false,
        suggestion: null,
        editing: false,
        pending: false,
        busy: false,
        error: null,
      });
      state.form.name = nameFor(state.form.task);
      if (!client) return;
      const definitions = workspace ? { workspace } : {};
      try {
        const [kinds, workflows] = await Promise.all([
          client.request('kinds.list', definitions),
          client.request('workflows.list', definitions),
        ]);
        state.kinds = kinds.kinds.filter((row) => row.valid);
        state.workflows = workflows.workflows.filter((row) => row.valid);
        state.form.name = nameFor(state.form.task);
      } catch (error) {
        state.error = (error as Error).message;
      }
      await suggest();
    },
    close() {
      clearTimeout(timer);
      asked++;
      state.session = null;
    },
    setTask(task) {
      state.form.task = task;
      if (!state.nameEdited) state.form.name = nameFor(task);
      changed();
    },
    setName(name) {
      state.form.name = name;
      state.nameEdited = name.trim() !== '';
    },
    setMission(mission) {
      state.form.mission = mission;
      state.missionEdited = true;
    },
    changed,
    problem: () =>
      launchProblem(
        state.form,
        state.pending && state.suggestion
          ? { ...state.suggestion, problems: [] }
          : state.suggestion,
      ),
    async launch() {
      const session = state.session;
      if (!client || !session || state.busy) return null;
      clearTimeout(timer);
      await suggest();
      const suggestion = state.suggestion;
      const problem = launchProblem(state.form, suggestion);
      if (problem || !suggestion) {
        state.error = problem;
        return null;
      }
      state.busy = true;
      try {
        const result = await client.request(
          'agent.create',
          createParams(session, state.form, suggestion),
        );
        state.session = null;
        return result;
      } catch (error) {
        state.error = (error as Error).message;
        return null;
      } finally {
        state.busy = false;
      }
    },
    async ask() {
      const session = state.session;
      if (!client || !session || state.busy || !state.form.task.trim()) return null;
      state.busy = true;
      try {
        const { card } = await client.request('launch.request', {
          session,
          instruction: state.form.task.trim(),
          ...(state.form.pick ? { kind: state.form.pick } : {}),
          ...(state.form.attachments.length ? { attachments: state.form.attachments } : {}),
        });
        state.session = null;
        return card;
      } catch (error) {
        state.error = (error as Error).message;
        return null;
      } finally {
        state.busy = false;
      }
    },
  };
}
