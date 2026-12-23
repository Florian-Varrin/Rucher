import { reactive } from 'vue';
import type { Client, LaunchProposalView, MethodParams, MethodResult } from '@rucher/protocol';
import {
  createParams,
  emptyForm,
  formFromProposal,
  groupOf,
  type KindRow,
  type LaunchForm,
  type LaunchGroup,
  requestParams,
  type Suggestion,
  suggestParams,
  type WorkflowRow,
} from './launch.ts';

const SUGGEST_DELAY_MS = 200;

export interface LauncherState {
  session: string | null;
  // request: the instruction and the optional pick; proposal: the confirmation of what is prepared.
  step: 'request' | 'proposal';
  // The ready proposal being confirmed; null for a direct launch.
  proposal: number | null;
  // Why that proposal waits for the supervisor, when the server said.
  proposalProblem: string | null;
  kinds: KindRow[];
  workflows: WorkflowRow[];
  form: LaunchForm;
  // What the first step lists.
  group: LaunchGroup;
  // Set by a hand edit: the suggestion no longer fills it.
  nameEdited: boolean;
  labelEdited: boolean;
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

// A spawn from a finished agent or a workflow step opens the proposal, not the request.
function opensProposal(preset: LaunchPreset): boolean {
  return preset.spawn === true || preset.workflowRun != null || preset.target != null;
}

export interface Launcher {
  readonly state: LauncherState;
  attach(client: Client): void;
  // The kinds and workflows of a workspace, for the selector and the palette.
  load(workspace: string | null): Promise<void>;
  open(session: string, workspace: string | null, preset?: LaunchPreset): Promise<void>;
  // Confirms a proposal the main prepared.
  openProposal(
    session: string,
    workspace: string | null,
    proposal: LaunchProposalView,
  ): Promise<void>;
  // The first step's secondary action: the proposal pre-filled from the instruction, the main left out.
  direct(): Promise<void>;
  back(): void;
  // Shows the other group, dropping a pick the list would no longer show.
  setGroup(group: LaunchGroup): void;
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
  // Has the main prepare the launch proposal; the request's number, or null when it cannot be made.
  ask(): Promise<number | null>;
}

export function createLauncher(): Launcher {
  const state = reactive<LauncherState>({
    session: null,
    step: 'request',
    proposal: null,
    proposalProblem: null,
    kinds: [],
    workflows: [],
    form: emptyForm(),
    group: 'Agents',
    nameEdited: false,
    labelEdited: false,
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

  function suggestParamsOf(): MethodParams<'launch.suggest'> | null {
    const session = state.session;
    return session
      ? suggestParams(session, state.form, state.missionEdited ? state.form.mission : undefined)
      : null;
  }

  async function suggest(): Promise<void> {
    const session = state.session;
    const params = suggestParamsOf();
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
      if (!state.nameEdited) state.form.name = suggestion.name ?? '';
      if (!state.labelEdited) state.form.label = suggestion.label ?? '';
      if (state.form.repo && !suggestion.repos.includes(state.form.repo)) state.form.repo = null;
    } catch (error) {
      if (ask !== asked) return;
      state.pending = false;
      state.suggestion = null;
      state.error = (error as Error).message;
    }
  }

  function begin(session: string, form: LaunchForm): void {
    clearTimeout(timer);
    // In place: views hold the form.
    Object.assign(state.form, emptyForm(), form);
    Object.assign(state, {
      session,
      step: 'request',
      group: 'Agents',
      proposal: null,
      proposalProblem: null,
      nameEdited: false,
      labelEdited: false,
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

  // Only what the server cannot know: an empty form. The rest is the suggestion's problems.
  function problemOf(stale: boolean): string | null {
    if (!state.form.task.trim()) return 'Write the task';
    if (!state.suggestion) return 'Pick a kind or a workflow';
    if (!state.form.name.trim()) return 'Name the agent';
    return stale ? null : (state.suggestion.problems[0] ?? null);
  }

  function changed(): void {
    if (state.step !== 'proposal') return;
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
    async open(session, workspace, preset = {}) {
      begin(session, { ...emptyForm(), ...preset });
      state.step = opensProposal(preset) ? 'proposal' : 'request';
      await load(workspace);
      if (state.form.pick) state.group = groupOf(state.form.pick, state.kinds, state.workflows);
      if (state.step === 'proposal') await suggest();
    },
    async openProposal(session, workspace, proposal) {
      begin(session, formFromProposal(proposal));
      state.step = 'proposal';
      state.proposal = proposal.id;
      state.proposalProblem = proposal.problem;
      state.nameEdited = true;
      state.labelEdited = state.form.label !== '';
      state.missionEdited = state.form.mission !== '';
      await load(workspace);
      await suggest();
    },
    async direct() {
      if (!state.form.pick || !state.form.task.trim()) return;
      state.step = 'proposal';
      await suggest();
    },
    back() {
      clearTimeout(timer);
      asked++;
      state.pending = false;
      state.step = 'request';
      state.proposal = null;
      state.proposalProblem = null;
      state.editing = false;
      state.missionEdited = false;
      state.form.mission = '';
      if (!state.nameEdited) state.form.name = '';
      if (!state.labelEdited) state.form.label = '';
      state.form.then = null;
      state.suggestion = null;
    },
    setGroup(group) {
      if (group === state.group) return;
      state.group = group;
      state.form.pick = '';
    },
    async dismiss() {
      const session = state.session;
      const proposal = state.proposal;
      if (!client || !session || proposal === null) return false;
      try {
        await client.request('launch.dismiss', { session, proposal });
        state.session = null;
        return true;
      } catch (error) {
        state.error = (error as Error).message;
        return false;
      }
    },
    setLabel(label) {
      state.form.label = label;
      state.labelEdited = label.trim() !== '';
    },
    close() {
      clearTimeout(timer);
      asked++;
      state.session = null;
    },
    setTask(task) {
      state.form.task = task;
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
    problem: () => problemOf(state.pending),
    async launch() {
      const session = state.session;
      if (!client || !session || state.busy) return null;
      clearTimeout(timer);
      await suggest();
      const suggestion = state.suggestion;
      const problem = problemOf(false);
      if (problem || !suggestion) {
        state.error = problem;
        return null;
      }
      state.busy = true;
      try {
        const result = await client.request(
          'agent.create',
          createParams(session, state.form, suggestion, state.proposal),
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
        const { proposal } = await client.request('launch.request', params);
        state.session = null;
        return proposal;
      } catch (error) {
        state.error = (error as Error).message;
        return null;
      } finally {
        state.busy = false;
      }
    },
  };
}
