import { reactive } from 'vue';
import type { MethodResult } from '@rucher/protocol';
import { earlyValue } from '../desk/early.ts';
import type { Desk } from '../desk/store.ts';
import { choiceEarly, type ChoiceDesk, sendChoice } from './choose.ts';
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
  desk: ChoiceDesk & Pick<Desk, 'early'>,
  modal: Pick<Modal, 'state'>,
  session: string,
  agent: string,
) {
  const key = planKey(session, agent);
  const subject = `plan/${session}/${agent}`;
  // The choices not yet read back, by step and field.
  const pending = (): Record<string, string | null> | undefined =>
    earlyValue(desk.early.state, subject) as Record<string, string | null> | undefined;
  const choice = <T extends { value: string | null }>(
    step: string,
    field: RunField,
    read: T,
  ): T => {
    const values = pending();
    const at = `${step}\n${field}`;
    return values && at in values ? { ...read, value: values[at]! } : read;
  };
  const state = reactive({
    plan: null as Plan | null,
    questions: [] as MethodResult<'questions.list'>['questions'],
    dropped: null as Dropped | null,
    read: {
      choices: null as { step: string; fields: StepFields } | null,
      load: null as StepLoad | null,
    },
    get choices(): { step: string; fields: StepFields } | null {
      const read = this.read.choices;
      if (!read) return null;
      return {
        step: read.step,
        fields: read.fields.map((field) => choice(read.step, field.field, field)),
      };
    },
    get load(): StepLoad | null {
      const read = this.read.load;
      return read && choice(read.step, 'load', read);
    },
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
  // The step whose choices were last asked for, and that request.
  let asked: string | null = null;
  let choosing = Promise.resolve();

  function choose(step: string | null): Promise<void> {
    asked = step;
    choosing = readChoices(step);
    return choosing;
  }

  async function readChoices(step: string | null): Promise<void> {
    const turn = ++asking;
    const { read } = state;
    if (read.choices?.step !== step) read.choices = null;
    if (read.load?.step !== step) read.load = null;
    const edits = state.plan?.stepEdit;
    const editable = edits !== undefined && edits.refused === undefined;
    if (!editable) read.choices = null;
    if (step === null || !state.plan) return;
    try {
      const { fields, load } = await desk.request('plan.stepChoices', { session, agent, step });
      if (turn !== asking) return;
      if (editable) read.choices = { step, fields };
      read.load = load ? { step, ...load } : null;
    } catch (error) {
      // An amendment may hold no such step any more: one only read goes without its load.
      if (turn === asking && editable) state.error = (error as Error).message;
    }
  }

  // Also waits for a request made while waiting.
  async function chosen(): Promise<void> {
    void choose(asked);
    let last;
    do {
      last = choosing;
      await last;
    } while (last !== choosing);
  }

  // Step changes on their way, the version the last one made, and how often the plan moved under one.
  let changes = 0;
  let made: number | null = null;
  let moved = 0;
  let changing: Promise<void> | null = null;

  async function setStep(step: string, field: RunField, value: string | null): Promise<void> {
    const { plan } = state;
    if (!plan || edit() || state.saving) return;
    const seen = plan.version;
    const since = moved;
    state.saveError = null;
    state.updated = null;
    changes += 1;

    async function request(): Promise<void> {
      const base = made ?? seen;
      try {
        // Made on a version the user was since shown to be stale.
        if (since !== moved) throw new Error('Not sent');
        const { version } = await desk.request('plan.setStep', {
          session,
          agent,
          base,
          step,
          field,
          value,
        });
        written = made = version;
        if (version !== base) modal.state.saved = { session, agent, version, base };
      } catch (error) {
        if (since === moved) refuse(error);
        throw error;
      } finally {
        changes -= 1;
        // Only the last one reads, before what it shows is given up.
        if (changes === 0) {
          await load();
          await chosen();
          if (changes === 0) made = null;
        }
      }
    }

    const sending = desk.early.send(
      subject,
      { type: 'value', value: { ...pending(), [`${step}\n${field}`]: value } },
      request,
    );
    const done = sending.then(
      () => undefined,
      () => desk.early.clear(subject),
    );
    changing = done;
    await done;
    if (changing === done) changing = null;
  }

  function refuse(error: unknown): void {
    const data = (error as { data?: ErrorData }).data;
    if (data?.code === 'PLAN_CHANGED') moved += 1;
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

  async function answer(item: string, option: string): Promise<void> {
    if (state.saving || choiceEarly(desk, session, item)?.effect) return;
    // It must not start on what a change still on its way replaces.
    if (changing) {
      state.saving = true;
      await changing;
      state.saving = false;
      if (state.saveError) return;
    }
    state.saveError = null;
    const { shown, sent } = sendChoice(desk, session, item, option);
    if (!shown) state.saving = true;
    try {
      await sent;
    } catch (error) {
      state.saveError = (error as Error).message;
    }
    await load();
    if (!shown) state.saving = false;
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
