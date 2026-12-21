import { reactive } from 'vue';
import type { Client, LaunchCardView, MethodResult } from '@rucher/protocol';
import {
  createParams,
  emptyForm,
  formFromCard,
  freshName,
  type KindRow,
  kindWords,
  type LaunchForm,
  launchProblem,
  nameFromTask,
  requestParams,
  type Suggestion,
  suggestParams,
  taskLabel,
  type WorkflowRow,
} from './launch.ts';

const SUGGEST_DELAY_MS = 200;

export interface LauncherState {
  session: string | null;
  // request: the instruction and the optional pick; card: the confirmation of what is prepared.
  step: 'request' | 'card';
  // The ready card being confirmed; null for a direct launch.
  card: number | null;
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
> & { spawn?: boolean };

// A spawn from a finished agent or a workflow step opens the card, not the request.
function opensCard(preset: LaunchPreset): boolean {
  return preset.spawn === true || preset.workflowRun != null || preset.target != null;
}

export interface Launcher {
  readonly state: LauncherState;
  attach(client: Client): void;
  // The kinds and workflows of a workspace, for the selector and the palette.
  load(workspace: string | null): Promise<void>;
  open(
    session: string,
    workspace: string | null,
    preset?: LaunchPreset,
    taken?: readonly string[],
  ): Promise<void>;
  // Confirms a card the main prepared.
  openCard(
    session: string,
    workspace: string | null,
    card: LaunchCardView,
    taken?: readonly string[],
  ): Promise<void>;
  // The first step's secondary action: the card pre-filled from the instruction, the main left out.
  direct(): Promise<void>;
  back(): void;
  dismiss(): Promise<boolean>;
  close(): void;
  setLabel(label: string): void;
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
    step: 'request',
    card: null,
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
  // A direct launch takes the server's name for the task.
  let serverNamed = false;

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
      if (serverNamed && !state.nameEdited && suggestion.name) {
        state.form.name = freshName(suggestion.name, new Set(state.taken));
      }
      if (state.form.repo && !suggestion.repos.includes(state.form.repo)) state.form.repo = null;
    } catch (error) {
      if (ask !== asked) return;
      state.pending = false;
      state.suggestion = null;
      state.error = (error as Error).message;
    }
  }

  function begin(session: string, form: LaunchForm, taken: readonly string[]): void {
    clearTimeout(timer);
    serverNamed = false;
    // In place: views hold the form.
    Object.assign(state.form, emptyForm(), form);
    Object.assign(state, {
      session,
      step: 'request',
      card: null,
      taken: [...taken],
      nameEdited: false,
      missionEdited: false,
      suggestion: null,
      editing: false,
      pending: false,
      busy: false,
      error: null,
    });
  }

  async function load(workspace: string | null): Promise<void> {
    if (!client) return;
    const definitions = workspace ? { workspace } : {};
    try {
      const [kinds, workflows] = await Promise.all([
        client.request('kinds.list', definitions),
        client.request('workflows.list', definitions),
      ]);
      state.kinds = kinds.kinds.filter((row) => row.valid);
      state.workflows = workflows.workflows.filter((row) => row.valid);
    } catch (error) {
      state.error = (error as Error).message;
    }
  }

  function nameFor(task: string): string {
    return freshName(nameFromTask(task, kindWords(state.kinds)), new Set(state.taken));
  }

  function changed(): void {
    if (state.step !== 'card') return;
    clearTimeout(timer);
    state.pending = true;
    timer = setTimeout(() => void suggest(), SUGGEST_DELAY_MS);
  }

  return {
    state,
    attach(connected) {
      client = connected;
    },
    load,
    async open(session, workspace, preset = {}, taken = []) {
      begin(session, { ...emptyForm(), ...preset }, taken);
      state.step = opensCard(preset) ? 'card' : 'request';
      if (state.step === 'card') state.form.label = taskLabel(state.form.task);
      state.form.name = nameFor(state.form.task);
      await load(workspace);
      state.form.name = nameFor(state.form.task);
      if (state.step === 'card') await suggest();
    },
    async openCard(session, workspace, card, taken = []) {
      begin(session, formFromCard(card), taken);
      state.step = 'card';
      state.card = card.id;
      state.nameEdited = true;
      state.missionEdited = state.form.mission !== '';
      await load(workspace);
      await suggest();
    },
    async direct() {
      if (!state.form.pick || !state.form.task.trim()) return;
      state.step = 'card';
      serverNamed = true;
      state.form.label = taskLabel(state.form.task);
      await suggest();
    },
    back() {
      clearTimeout(timer);
      asked++;
      serverNamed = false;
      state.pending = false;
      state.step = 'request';
      state.card = null;
      state.editing = false;
      state.missionEdited = false;
      state.form.mission = '';
      state.suggestion = null;
    },
    async dismiss() {
      const session = state.session;
      const card = state.card;
      if (!client || !session || card === null) return false;
      try {
        await client.request('launch.dismiss', { session, card });
        state.session = null;
        return true;
      } catch (error) {
        state.error = (error as Error).message;
        return false;
      }
    },
    setLabel(label) {
      state.form.label = label;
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
          createParams(session, state.form, suggestion, state.card),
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
      const params = session && requestParams(session, state.form);
      if (!client || !params || state.busy) return null;
      state.busy = true;
      try {
        const { card } = await client.request('launch.request', params);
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
