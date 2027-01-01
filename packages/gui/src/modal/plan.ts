import { reactive } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import type { Desk } from '../desk/store.ts';
import { droppedEdit, type LineDiff, lineDiff } from './diff.ts';
import { coalesced } from './read.ts';
import { changed, type Modal, type PlanEdit, planKey } from './store.ts';

export type Plan = MethodResult<'plan.show'>;
export type StepFields = MethodResult<'plan.stepChoices'>['fields'];
export type Load = MethodResult<'plan.stepChoices'>['load'];
export type StepLoad = Load & { step: string };
export type RunField = StepFields[number]['field'] | 'load';
// One choice of a step among those the server offers.
export interface RunRow {
  field: RunField;
  label: string;
  value: string | null;
  choices: (StepFields[number]['choices'][number] & { explanation?: string })[];
}

// A supervisor's or the session's edit that the current version does not hold.
export interface Dropped {
  author: Plan['author'];
  version: number;
  content: string;
  lines: LineDiff;
}

// The last run of edits made after a version of the agent, when the agent handed in over it.
export function coveredRun(versions: Plan['versions']): { from: number; edit: number } | null {
  if (versions.at(-1)?.author !== 'agent') return null;
  const edit = versions.findLastIndex((version) => version.author !== 'agent');
  if (edit < 0) return null;
  const from = versions.slice(0, edit).findLastIndex((version) => version.author === 'agent');
  return from < 0 ? null : { from: versions[from]!.n, edit: versions[edit]!.n };
}

interface ErrorData {
  code?: unknown;
  version?: number;
  content?: string;
  // The change asked of a step, made on the version it was asked from.
  yours?: string;
}

export function createPlanView(
  desk: Pick<Desk, 'request'>,
  modal: Pick<Modal, 'state'>,
  session: string,
  agent: string,
) {
  const key = planKey(session, agent);
  const state = reactive({
    plan: null as Plan | null,
    questions: [] as MethodResult<'questions.list'>['questions'],
    dropped: null as Dropped | null,
    choices: null as { step: string; fields: StepFields } | null,
    load: null as StepLoad | null,
    // Lines the latest edit changed against the agent's own last version.
    edited: null as { author: Plan['author']; lines: LineDiff } | null,
    error: null as string | null,
    // A save that did not happen: reading the plan again says nothing of it.
    saveError: null as string | null,
    // Said once a newer version replaced what was being read.
    updated: null as string | null,
    saving: false,
    // A first Esc on a changed text: the next one discards it.
    leaving: false,
  });
  const edit = (): PlanEdit | undefined => modal.state.edits[key];

  async function show(version?: number): Promise<Plan> {
    return desk.request('plan.show', {
      session,
      agent,
      ...(version === undefined ? {} : { version }),
    });
  }

  // The version this view wrote: its arrival is no news.
  let written: number | null = null;

  const load = coalesced(read);

  async function read(): Promise<void> {
    try {
      const plan = await show();
      const run = coveredRun(plan.versions);
      let dropped: Dropped | null = null;
      if (run) {
        const [before, made] = await Promise.all([show(run.from), show(run.edit)]);
        const lines = droppedEdit(before.content, made.content, plan.content);
        if (lines.added.length + lines.removed.length > 0) {
          dropped = { author: made.author, version: made.version, content: made.content, lines };
        }
      }
      let edited: { author: Plan['author']; lines: LineDiff } | null = null;
      const own = plan.versions.findLast((version) => version.author === 'agent');
      if (plan.author !== 'agent' && own) {
        const base = await show(own.n);
        edited = { author: plan.author, lines: lineDiff(base.content, plan.content) };
      }
      const { questions } = await desk.request('questions.list', { session, agent, all: true });
      const news = plan.version !== written && plan.version !== state.plan?.version;
      if (state.plan && news && !edit()) {
        state.updated = `Version ${plan.version}, by ${plan.author}, replaced what you read.`;
      }
      Object.assign(state, { plan, dropped, edited, questions, error: null });
    } catch (error) {
      state.error = (error as Error).message;
    }
  }

  let asking = 0;
  async function choose(step: string | null): Promise<void> {
    const turn = ++asking;
    if (state.choices?.step !== step) state.choices = null;
    if (state.load?.step !== step) state.load = null;
    const edits = state.plan?.stepEdit;
    const editable = edits !== undefined && edits.refused === undefined;
    if (!editable) state.choices = null;
    if (step === null || !state.plan) return;
    try {
      const { fields, load } = await desk.request('plan.stepChoices', { session, agent, step });
      if (turn !== asking) return;
      if (editable) state.choices = { step, fields };
      state.load = load ? { step, ...load } : null;
    } catch (error) {
      // An amendment may hold no such step any more: one only read goes without its load.
      if (turn === asking && editable) state.error = (error as Error).message;
    }
  }

  async function setStep(step: string, field: RunField, value: string | null): Promise<void> {
    const { plan } = state;
    if (!plan || edit() || state.saving) return;
    state.saving = true;
    state.saveError = null;
    state.updated = null;
    try {
      const { version } = await desk.request('plan.setStep', {
        session,
        agent,
        base: plan.version,
        step,
        field,
        value,
      });
      written = version;
      if (version !== plan.version) {
        modal.state.saved = { session, agent, version, base: plan.version };
      }
    } catch (error) {
      const data = (error as { data?: ErrorData }).data;
      // Both texts side by side, as for an edit of the text.
      if (data?.code === 'PLAN_CHANGED' && data.yours !== undefined && !edit()) {
        const current = { version: data.version!, content: data.content! };
        modal.state.edits[key] = {
          session,
          agent,
          text: data.yours,
          base: current.version,
          original: current.content,
          refused: current,
        };
      }
      state.saveError = (error as Error).message;
    }
    // Busy until the version the next change is made on is read.
    await load();
    state.saving = false;
  }

  // A step's choice answers the item that waits, as the item itself would.
  async function answer(item: string, option: string): Promise<void> {
    if (state.saving) return;
    state.saving = true;
    state.saveError = null;
    try {
      await desk.request('pending.reply', { session, item, option }, { timeoutMs: 10 * 60_000 });
    } catch (error) {
      state.saveError = (error as Error).message;
    }
    await load();
    state.saving = false;
  }

  function open(beside?: string): void {
    const { plan } = state;
    if (!plan || plan.frozen) return;
    const current = edit();
    state.leaving = false;
    state.updated = null;
    if (current && changed(current)) return;
    modal.state.edits[key] = {
      session,
      agent,
      text: beside ?? plan.content,
      base: plan.version,
      original: plan.content,
      ...(beside === undefined
        ? {}
        : { refused: { version: plan.version, content: plan.content }, restored: true }),
    };
  }

  function write(text: string): void {
    const current = edit();
    if (!current || current.text === text) return;
    current.text = text;
    state.leaving = false;
    state.saveError = null;
  }

  function discard(): void {
    delete modal.state.edits[key];
    state.leaving = false;
    state.error = null;
    state.saveError = null;
  }

  return {
    state,
    edit,
    load,
    start: (): void => open(),
    // The dropped edit's text, beside the current version it would replace.
    restore(): void {
      if (state.dropped) open(state.dropped.content);
    },
    write,
    discard,
    choose,
    setStep,
    answer,
    // True when this layer took the Esc.
    escape(): boolean {
      const current = edit();
      if (!current) return false;
      if (changed(current) && !state.leaving) state.leaving = true;
      else discard();
      return true;
    },
    async save(): Promise<void> {
      const current = edit();
      if (!current || state.saving) return;
      if (!changed(current) && !current.refused) return discard();
      const { text: sent, base } = current;
      state.saving = true;
      state.leaving = false;
      state.saveError = null;
      try {
        const { version } = await desk.request('plan.save', {
          session,
          agent,
          content: sent,
          base,
        });
        written = version;
        const now = edit();
        // Typed during the save: the edit stays open over what was just saved.
        if (now && now.text !== sent) {
          Object.assign(now, {
            base: version,
            original: sent,
            refused: undefined,
            restored: undefined,
          });
        } else delete modal.state.edits[key];
        modal.state.saved = { session, agent, version, base };
      } catch (error) {
        const data = (error as { data?: ErrorData }).data;
        const now = edit();
        if (data?.code === 'PLAN_CHANGED' && now) {
          now.base = data.version!;
          now.refused = { version: data.version!, content: data.content! };
          now.restored = undefined;
        }
        state.saveError = (error as Error).message;
      } finally {
        state.saving = false;
      }
      await load();
    },
  };
}

export type PlanView = ReturnType<typeof createPlanView>;
