import { reactive } from 'vue';
import type { Client, LaunchProposalView, MethodParams, MethodResult } from '@rucher/protocol';
import {
  briefRows,
  changedFields,
  createParams,
  emptyForm,
  formFromProposal,
  type KindRow,
  type LaunchForm,
  requestParams,
  type Suggestion,
  suggestParams,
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
  // Its why, done and budget, shown and not edited.
  brief: ReturnType<typeof briefRows>;
  kinds: KindRow[];
  form: LaunchForm;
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

export type LaunchPreset = Partial<Pick<LaunchForm, 'task' | 'pick' | 'target' | 'mode'>> & {
  spawn?: boolean;
};

// A spawn from a finished agent opens the proposal, not the request.
function opensProposal(preset: LaunchPreset): boolean {
  return preset.spawn === true || preset.target != null;
}

export interface Launcher {
  readonly state: LauncherState;
  attach(client: Client): void;
  // The kinds of a workspace, for the selector and the palette.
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
  dismiss(): Promise<boolean>;
  close(): void;
  setLabel(label: string): void;
  setTask(task: string): void;
  setName(name: string): void;
  setMission(mission: string): void;
  // After the harness field changed.
  setHarness(): void;
  // After any other field changed.
  changed(): void;
  problem(): string | null;
  // The texts written and not sent, by session, with the proposal they were changed on if any.
  unsent(): { session: string; proposal: number | null }[];
  launch(): Promise<MethodResult<'agent.create'> | null>;
  // Has the main prepare the launch proposal; the request's number, or null when it cannot be made.
  ask(): Promise<number | null>;
}

// `dismissal` shows the request gone at once; without it, the window waits for the server.
export function createLauncher(
  dismissal?: (session: string, proposal: number) => Promise<void>,
): Launcher {
  const state = reactive<LauncherState>({
    session: null,
    step: 'request',
    proposal: null,
    proposalProblem: null,
    brief: [],
    kinds: [],
    form: emptyForm(),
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
  // The harness before a switch not answered yet.
  let switchedFrom: Suggestion['harness'] | undefined;
  // The instructions typed and not sent, per session.
  const unsent = new Map<string, string>();
  // The texts changed on a prepared proposal, until it is launched or dismissed.
  const edits = new Map<string, Partial<Pick<LaunchForm, 'task' | 'mission'>>>();
  let prepared: {
    key: string;
    workspace: string | null;
    task: string;
    mission: string;
    given: LaunchForm;
    version: string | undefined;
  } | null = null;
  // An answer may come after its window was closed, even after another one opened.
  let opening = 0;
  // The open window began on its instruction: a proposal from elsewhere holds someone else's text.
  let typing = false;

  function keep(): void {
    if (!state.session) return;
    if (typing) {
      if (state.form.task.trim()) unsent.set(state.session, state.form.task);
      else unsent.delete(state.session);
    } else if (prepared) {
      const { task, mission } = state.form;
      edits.set(prepared.key, {
        ...(task === prepared.task ? {} : { task }),
        ...(state.missionEdited && mission !== prepared.mission ? { mission } : {}),
      });
    }
  }

  // A newer text, typed while this one was sent, stays.
  function forget(session: string, sent: string): void {
    if (unsent.get(session) === sent) unsent.delete(session);
    if (typing && state.session === session && state.form.task === sent) state.form.task = '';
  }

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
      const from = switchedFrom;
      switchedFrom = undefined;
      const unheld = from && from !== suggestion.harness ? (suggestion.unheld ?? []) : [];
      if (unheld.includes('model')) state.form.model = '';
      if (unheld.includes('effort')) state.form.effort = null;
      if (unheld.length) return await suggest();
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
    keep();
    opening++;
    typing = false;
    switchedFrom = undefined;
    prepared = null;
    // In place: views hold the form.
    Object.assign(state.form, emptyForm(), form);
    Object.assign(state, {
      session,
      step: 'request',
      proposal: null,
      proposalProblem: null,
      brief: [],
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
      const kinds = await client.request('kinds.list', definitions);
      state.kinds = kinds.kinds.filter((row) => row.valid);
    } catch (error) {
      state.error = (error as Error).message;
    }
  }

  // Only what the server cannot know: an empty form. The rest is the suggestion's problems.
  function problemOf(stale: boolean): string | null {
    if (!state.form.task.trim()) return 'Write the task';
    if (!state.suggestion) return 'Pick a kind';
    if (!state.form.name.trim()) return 'Name the agent';
    return stale ? null : (state.suggestion.problems[0] ?? null);
  }

  function changed(): void {
    if (state.step !== 'proposal') return;
    clearTimeout(timer);
    state.pending = true;
    timer = setTimeout(() => void suggest(), SUGGEST_DELAY_MS);
  }

  async function openProposal(
    session: string,
    workspace: string | null,
    proposal: LaunchProposalView,
  ): Promise<void> {
    begin(session, formFromProposal(proposal));
    const { task, mission } = state.form;
    const given = formFromProposal(proposal);
    const { version } = proposal;
    prepared = { key: `${session}/${proposal.id}`, workspace, task, mission, given, version };
    const edited = edits.get(prepared.key);
    Object.assign(state.form, edited);
    state.step = 'proposal';
    state.proposal = proposal.id;
    state.proposalProblem = proposal.problem;
    state.brief = briefRows(proposal);
    state.nameEdited = true;
    state.labelEdited = state.form.label !== '';
    state.missionEdited = edited?.mission !== undefined || state.form.mission !== '';
    await load(workspace);
    await suggest();
  }

  // Shows the proposal as it now is, under what the human had changed, and waits for a new launch.
  async function showNewVersion(why: string): Promise<void> {
    const { session, proposal: id, editing } = state;
    if (!client || !session || !prepared) return;
    const { given, workspace } = prepared;
    const changes = changedFields(given, state.form);
    if (!state.missionEdited) delete changes.mission;
    const sending = opening;
    const snapshot = await client.request('state.snapshot', {});
    const current = snapshot.workspaces
      .flatMap((one) => one.sessions)
      .find((view) => view.id === session)
      ?.proposals.find((one) => one.id === id);
    if (sending !== opening) return;
    if (!current) {
      state.error = why;
      return;
    }
    const shown = openProposal(session, workspace, current);
    const reopened = opening;
    // Nothing launches before the new version can be read.
    state.busy = true;
    await shown;
    if (reopened !== opening) return;
    Object.assign(state.form, changes);
    state.editing = editing;
    if (changes.label !== undefined) state.labelEdited = changes.label.trim() !== '';
    if (changes.mission !== undefined) state.missionEdited = true;
    await suggest();
    if (reopened !== opening) return;
    state.error = why;
    state.busy = false;
  }

  return {
    state,
    attach(connected) {
      client = connected;
    },
    load,
    async open(session, workspace, preset = {}) {
      keep();
      const task = preset.task || (opensProposal(preset) ? '' : (unsent.get(session) ?? ''));
      begin(session, { ...emptyForm(), ...preset, task });
      typing = !opensProposal(preset);
      // The window holds it now: closing puts it back.
      if (typing) unsent.delete(session);
      state.step = typing ? 'request' : 'proposal';
      await load(workspace);
      if (state.step === 'proposal') await suggest();
    },
    openProposal,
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
      state.brief = [];
      state.editing = false;
      state.missionEdited = false;
      state.form.mission = '';
      if (!state.nameEdited) state.form.name = '';
      if (!state.labelEdited) state.form.label = '';
      state.form.then = null;
      state.suggestion = null;
    },
    async dismiss() {
      const session = state.session;
      const proposal = state.proposal;
      if (!client || !session || proposal === null) return false;
      const sending = opening;
      try {
        if (dismissal) {
          const sent = dismissal(session, proposal);
          this.close();
          await sent;
        } else {
          await client.request('launch.dismiss', { session, proposal });
          if (sending === opening) state.session = null;
        }
        edits.delete(`${session}/${proposal}`);
        return true;
      } catch (error) {
        // A window already closed shows nothing: whoever gave `dismissal` says why.
        if (!dismissal && sending === opening) state.error = (error as Error).message;
        return false;
      }
    },
    setLabel(label) {
      state.form.label = label;
      state.labelEdited = label.trim() !== '';
    },
    close() {
      keep();
      opening++;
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
    setHarness() {
      switchedFrom ??= state.suggestion?.harness;
      changed();
    },
    problem: () => problemOf(state.pending),
    unsent() {
      keep();
      return [
        ...[...unsent.keys()].map((session) => ({ session, proposal: null })),
        ...[...edits]
          .filter(([, { task, mission }]) => task?.trim() || mission?.trim())
          .map(([key]) => {
            const at = key.lastIndexOf('/');
            return { session: key.slice(0, at), proposal: Number(key.slice(at + 1)) };
          }),
      ];
    },
    async launch() {
      const session = state.session;
      if (!client || !session || state.busy) return null;
      clearTimeout(timer);
      const sending = opening;
      state.error = null;
      await suggest();
      if (sending !== opening) return null;
      const suggestion = state.suggestion;
      const problem = problemOf(false);
      if (problem || !suggestion) {
        state.error ??= problem;
        return null;
      }
      state.busy = true;
      const sent = typing ? state.form.task : null;
      const proposal = state.proposal;
      const params = createParams(session, state.form, suggestion, proposal, prepared ?? undefined);
      // Their instruction, unless they changed the mission: what they took out of it is not asked for.
      const typed = typing ? (state.missionEdited ? params.mission : sent?.trim()) : undefined;
      try {
        const result = await client.request('agent.create', {
          ...params,
          ...(typed ? { typed } : {}),
        });
        if (sent !== null) forget(session, sent);
        if (proposal !== null) edits.delete(`${session}/${proposal}`);
        if (sending === opening) state.session = null;
        return result;
      } catch (error) {
        if (sending !== opening) return null;
        const { message, data } = error as Error & { data?: { code?: unknown } };
        if (data?.code === 'LAUNCH_PROPOSAL_CHANGED') {
          await showNewVersion(message);
        } else state.error = message;
        return null;
      } finally {
        if (sending === opening) state.busy = false;
      }
    },
    async ask() {
      const session = state.session;
      const params = session && requestParams(session, state.form);
      if (!client || !params || state.busy) return null;
      state.busy = true;
      const sent = state.form.task;
      const sending = opening;
      try {
        const { proposal } = await client.request('launch.request', params);
        forget(session, sent);
        if (sending === opening) state.session = null;
        return proposal;
      } catch (error) {
        if (sending === opening) state.error = (error as Error).message;
        return null;
      } finally {
        if (sending === opening) state.busy = false;
      }
    },
  };
}
