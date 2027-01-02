import { getCurrentScope, onScopeDispose, reactive } from 'vue';
import { ERROR_CODES, type MethodResult, ProtocolError } from '@rucher/protocol';
import { type EarlyEffects, earlyValue, LOST, NOT_CONNECTED, unanswered } from '../desk/early.ts';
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

// What every view of a plan holds of its step changes.
interface Changes {
  // Values by step and field, one entry per change that was not refused.
  values: Record<string, string | null>[];
  // Requests on their way.
  sending: number;
  // The version the last one made.
  made: number | null;
  // How often the plan moved under one.
  moved: number;
  refusals: number;
  refusal: string | null;
  // The value last asked of each step and field.
  asked: Record<string, string | null>;
  // Over once the last change is confirmed or refused.
  settled: Promise<void> | null;
  // The version a view wrote: its arrival is no news.
  written: number | null;
  readers: Set<() => Promise<void>>;
}

const held = new WeakMap<EarlyEffects, Map<string, Changes>>();

function changesOf(early: EarlyEffects, subject: string): Changes {
  const plans = held.get(early) ?? new Map<string, Changes>();
  held.set(early, plans);
  const changes =
    plans.get(subject) ??
    (reactive({
      values: [],
      sending: 0,
      made: null,
      moved: 0,
      refusals: 0,
      refusal: null,
      asked: {},
      settled: null,
      written: null,
      readers: new Set(),
    }) as Changes);
  plans.set(subject, changes);
  return changes;
}

export function createPlanView(
  desk: ChoiceDesk & Pick<Desk, 'early'>,
  modal: Pick<Modal, 'state'>,
  session: string,
  agent: string,
) {
  const key = planKey(session, agent);
  const subject = `plan/${session}/${agent}`;
  const shared = changesOf(desk.early, subject);
  // The choices not yet read back, by step and field.
  const pending = (): Record<string, string | null> | undefined => {
    const values = earlyValue(desk.early.state, subject) as Changes['values'] | undefined;
    return values && Object.assign({}, ...values);
  };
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

  const load = coalesced(read);
  // A view reads again after a change only if it ever read.
  let reading = false;

  async function read(): Promise<void> {
    reading = true;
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
      const news = plan.version !== shared.written && plan.version !== state.plan?.version;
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

  async function reread(): Promise<void> {
    if (!reading) return;
    await load();
    await chosen();
  }
  shared.readers.add(reread);
  if (getCurrentScope()) onScopeDispose(() => shared.readers.delete(reread));

  async function setStep(step: string, field: RunField, value: string | null): Promise<void> {
    const { plan } = state;
    if (!plan || edit() || state.saving) return;
    const seen = plan.version;
    const since = shared.moved;
    state.saveError = null;
    state.updated = null;
    const target = `${step}\n${field}`;
    const change = { [target]: value };
    shared.asked[target] = value;
    let cut = false;
    let base = seen;
    // The server drops the model and effort of a step that changes harness.
    if (field === 'harness') {
      const read = state.choices?.step === step ? state.choices.fields : [];
      const at = `${step}\nharness`;
      const now = pending();
      const current = now && at in now ? now[at] : read.find((one) => one.field === field)?.value;
      if (current !== value) {
        change[`${step}\nmodel`] = null;
        change[`${step}\neffort`] = null;
      }
    }
    shared.sending += 1;
    const at = shared.values.push(change) - 1;
    // As the list holds it, to find it again.
    const entry = shared.values[at]!;

    async function request(): Promise<void> {
      base = Math.max(shared.made ?? 0, seen);
      try {
        // Made on a version the user was since shown to be stale.
        if (since !== shared.moved) throw new Error('Not sent');
        const { version } = await desk.request('plan.setStep', {
          session,
          agent,
          base,
          step,
          field,
          value,
        });
        shared.written = shared.made = version;
        if (version !== base) modal.state.saved = { session, agent, version, base };
      } catch (error) {
        shared.values.splice(shared.values.indexOf(entry), 1);
        cut = unanswered(error) || (error as Error).message === NOT_CONNECTED;
        // Sent behind a lost one, it finds no connection: lost all the same.
        if (cut) throw new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, NOT_CONNECTED);
        shared.refusals += 1;
        if (since === shared.moved) refuse(error);
        throw error;
      } finally {
        shared.sending -= 1;
        // Only the last one reads, before what it shows is given up.
        if (shared.sending === 0) {
          if (!cut) await rereadAll();
          if (shared.sending === 0) {
            shared.made = null;
            shared.values.length = 0;
          }
        }
      }
    }

    const sent = desk.early.send(subject, { type: 'value', value: shared.values }, request).then(
      (one) => {
        if (!one.lost) return one.confirmed;
        // A later change of the same field speaks for this one.
        if (shared.asked[target] !== value) return;
        return checkCut(step, field, value, base);
      },
      () => desk.early.clear(subject),
    );
    const done = Promise.all([shared.settled, sent]).then(() => undefined);
    shared.settled = done;
    void done.then(() => {
      if (shared.settled === done) shared.settled = null;
    });
    await done;
  }

  const rereadAll = () => Promise.all([...shared.readers].map((one) => one()));

  // Whether the plan, read again, holds the change whose reply was lost.
  async function checkCut(
    step: string,
    field: RunField,
    value: string | null,
    base: number,
  ): Promise<void> {
    let there = false;
    try {
      const { fields, load } = await desk.request('plan.stepChoices', { session, agent, step });
      const now = field === 'load' ? load : fields.find((one) => one.field === field);
      there = now?.value === value;
      const { version } = await show();
      // The version this change made: no news, here or on the item.
      if (there && version === base + 1) {
        shared.written = version;
        modal.state.saved = { session, agent, version, base };
      }
    } catch {
      // Nothing says it was saved.
    }
    await rereadAll();
    if (!there) {
      shared.refusals += 1;
      state.saveError = shared.refusal = LOST.step;
    }
  }

  // Null when no step change is on its way; else whether all of them were taken.
  function settled(): Promise<boolean> | null {
    if (!shared.settled) return null;
    const since = shared.refusals;
    return (async () => {
      while (shared.settled) await shared.settled;
      if (shared.refusals === since) return true;
      state.saveError = shared.refusal;
      return false;
    })();
  }

  function refuse(error: unknown): void {
    const data = (error as { data?: ErrorData }).data;
    if (data?.code === 'PLAN_CHANGED') shared.moved += 1;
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
    state.saveError = shared.refusal = (error as Error).message;
  }

  async function answer(item: string, option: string): Promise<void> {
    if (state.saving || choiceEarly(desk, session, item)?.effect) return;
    // It must not start on what a change still on its way replaces.
    const changes = settled();
    if (changes) {
      state.saving = true;
      const taken = await changes;
      state.saving = false;
      if (!taken) return;
    }
    state.saveError = null;
    const { shown, sent } = sendChoice(desk, session, item, option, load);
    if (!shown) state.saving = true;
    try {
      await sent;
    } catch (error) {
      state.saveError = (error as Error).message;
    }
    if (shown) return;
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
    settled,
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
        shared.written = version;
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
