import { type Agent, keptSteps, type PlanJobStep } from '@rucher/carnet';
import type { JobStepView, PendingItem, Step, StepLive } from '@rucher/protocol';
import {
  amendmentText,
  heldStepText,
  stepAgainWhy,
  sentBackText,
  STEP_TEXT,
  STEP_WHY,
  stepAddedText,
  stepBlockedOnWhy,
  stepBlockedWhy,
  stepChangedText,
  stepClosedWhy,
  stepConfirmWhy,
  stepHeldText,
  stepOnOwnerText,
  stepOnYouText,
  stepPausedWhy,
  stepRoundText,
  stepWaitsText,
  stepWaitsWhy,
  WAITING_NOTE,
  waitsText,
} from '@rucher/render';
import { waitingApply } from './apply-choices.ts';
import type { Carnet } from './carnet.ts';
import { jobOwner } from './gestures.ts';
import { CONFIRM_OPTION, RESUME_OPTION, STEP_OPTION } from './pending.ts';
import { jobSchedule } from './scheduler.ts';

/** What only the process running a session knows of its steps. */
export interface StepLiveHost {
  // What waits on the supervisor now.
  items?: readonly PendingItem[] | undefined;
  // Why an agent has no room.
  waitReason?: ((agent: number) => string | undefined) | undefined;
  closed?: boolean | undefined;
}

const SETTLED: ReadonlySet<string> = new Set(['applied', 'done', 'skipped']);

type Choice = NonNullable<StepLive['choices']>[number];

const choicesOf = (item: PendingItem, only?: string): Choice[] =>
  item.options
    .filter((option) => only === undefined || option.id === only)
    .map(({ id, label }) => ({ item: item.id, option: id, label }));

/** Reads where each step of a job stands, as its views give it. */
function stepReader(carnet: Carnet, session: string, job: number, host: StepLiveHost) {
  const real = new Map(carnet.steps.views(session, job).map((view) => [view.step.id, view]));
  const rows = new Map(carnet.steps.frozen(job).map((row) => [row.step.id, row]));
  const schedule = jobSchedule(carnet, session, job);
  const items = host.items ?? [];
  const titles = (ids: readonly string[]) => ids.map((id) => real.get(id)?.step.title ?? id);

  // An agent that does several steps waits on the supervisor for its current one.
  const current = new Map<string, string>();
  for (const view of real.values()) {
    if (view.agent === null) continue;
    const before = current.get(view.agent);
    if (before !== undefined && SETTLED.has(view.state)) {
      if (!SETTLED.has(real.get(before)!.state)) continue;
    }
    current.set(view.agent, view.step.id);
  }

  const notStarted = (row: PlanJobStep) => row.status === 'pending' && row.agentId === null;

  function choices(id: string, row: PlanJobStep, asked: PendingItem | undefined): Choice[] {
    const found: Choice[] = [];
    for (const item of items) {
      if (item.id === `step:${job}:${id}`) found.push(...choicesOf(item));
      if (!notStarted(row)) continue;
      if (item.id.startsWith(`wave:${job}:`) && schedule?.confirm?.steps.includes(id)) {
        found.push(...choicesOf(item, CONFIRM_OPTION));
      }
      if (item.id === `job:${job}`) found.push(...choicesOf(item, RESUME_OPTION));
    }
    if (asked) found.push(...choicesOf(asked, STEP_OPTION.accept));
    return found;
  }

  function blockedWhy(view: JobStepView, row: PlanJobStep, agent: Agent | undefined): string {
    const stored = schedule?.blocked.find((one) => one.step === view.step.id);
    if (stored) return heldStepText(stored.reason, titles(stored.holds));
    if (!agent) return STEP_TEXT.blocked;
    if (agent.status === 'closed') return stepClosedWhy(agent.name);
    if (agent.status === 'blocked') return agent.note ?? stepBlockedWhy(agent.name);
    return agent.blockedOn
      ? stepBlockedOnWhy(agent.name, agent.blockedOn)
      : stepBlockedWhy(agent.name);
  }

  // Why nothing runs an agent that has work to do.
  function machine(agent: Agent): Omit<StepLive, 'choices'> | undefined {
    if (agent.status !== 'running') return undefined;
    if (agent.stopped?.kind === 'paused') {
      return { text: STEP_TEXT.machine, tone: 'held', why: stepPausedWhy(agent.stopped.cause) };
    }
    if (agent.stopped) return { text: STEP_TEXT.down, tone: 'yours', why: agent.stopped.cause };
    if (!agent.waitingForRoomSince) return undefined;
    const noted = agent.note?.startsWith(`${WAITING_NOTE}: `)
      ? agent.note.slice(WAITING_NOTE.length + 2)
      : undefined;
    const why = host.waitReason?.(agent.id) ?? noted ?? STEP_WHY.room;
    return { text: STEP_TEXT.machine, tone: 'held', why };
  }

  function unstarted(view: JobStepView): Omit<StepLive, 'choices'> {
    const id = view.step.id;
    if (view.state === 'waiting') {
      const on = titles(view.waitsOn);
      const why = [stepWaitsWhy(on), ...(schedule?.held ? [STEP_WHY.stopped] : [])].join(' ');
      return { text: stepWaitsText(on), tone: 'next', why };
    }
    const confirm = schedule?.confirm;
    if (confirm?.steps.includes(id)) {
      const why = stepConfirmWhy(confirm.wave, titles(confirm.steps));
      return { text: STEP_TEXT.confirm, tone: 'yours', why };
    }
    if (schedule?.held) return { text: STEP_TEXT.stopped, tone: 'yours', why: STEP_WHY.stopped };
    if (host.closed) return { text: STEP_TEXT.closed, tone: 'held', why: STEP_WHY.closed };
    return { text: STEP_TEXT.ready, tone: 'next', why: STEP_WHY.ready };
  }

  function waitsFor(word: string, asked: PendingItem): Omit<StepLive, 'choices'> {
    const why = asked.title;
    if (asked.expected?.who !== 'owner') return { text: stepOnYouText(word), tone: 'yours', why };
    const owner = jobOwner(carnet, session, job);
    return { text: stepOnOwnerText(word, owner), tone: 'held', why };
  }

  function base(view: JobStepView, row: PlanJobStep, asked: PendingItem | undefined): StepLive {
    const agent = row.agentId === null ? undefined : carnet.agents.byId(row.agentId);
    const { state } = view;
    if (SETTLED.has(state)) {
      const word = STEP_TEXT[state as 'applied' | 'done' | 'skipped'];
      if (asked) return waitsFor(word, asked);
      return { text: word, tone: state === 'skipped' ? 'skipped' : 'done' };
    }
    // An agent that waits for another is not stuck.
    const behind =
      state === 'blocked' && !asked && row.status !== 'blocked' && agent?.status !== 'blocked'
        ? agent?.blockedOn
        : undefined;
    if (agent && behind) {
      if (toCheck(view.step.id)) {
        return { text: STEP_TEXT.again, tone: 'held', why: stepAgainWhy(behind) };
      }
      const on = [...real.values()].find((one) => one.agent === behind)?.step.title ?? behind;
      const why = stepBlockedOnWhy(agent.name, behind);
      return { text: stepWaitsText([on]), tone: 'held', why };
    }
    if (state === 'blocked') {
      const yours =
        (asked !== undefined && asked.expected?.who !== 'owner') ||
        items.some((item) => item.id === `step:${job}:${view.step.id}`);
      const why = blockedWhy(view, row, agent);
      return { text: STEP_TEXT.blocked, tone: yours ? 'yours' : 'held', why };
    }
    if (state === 'waiting' || state === 'ready') return unstarted(view);

    const stopped = state === 'running' && agent ? machine(agent) : undefined;
    if (stopped) return stopped;
    const apply = agent?.status === 'apply' ? waitingApply(carnet, agent.id) : undefined;
    if (apply) {
      return apply.waitsFor
        ? { text: STEP_TEXT.applyWaits, tone: 'held', why: waitsText(apply.waitsFor) }
        : { text: STEP_TEXT.applying, tone: 'working' };
    }
    // Waiting for a step that waits to be sent back to it is no wait of its own.
    const heldBy = view.waitsOn.filter((id) => !toCheck(id));
    const handedIn =
      state === 'held' && heldBy.length > 0 ? stepHeldText(titles(heldBy)) : STEP_TEXT.handedIn;
    const atWork = state === 'running' && (!agent || agent.status === 'running');
    if (asked) {
      const word = state === 'running' ? STEP_TEXT.work : handedIn;
      return waitsFor(word, asked);
    }
    if (state === 'held') {
      const why = heldBy.length > 0 ? { why: stepWaitsWhy(titles(heldBy)) } : {};
      return { text: handedIn, tone: 'held', ...why };
    }
    if (state === 'handed-in') return { text: STEP_TEXT.handedIn, tone: 'held' };
    return atWork
      ? { text: STEP_TEXT.work, tone: 'working' }
      : { text: STEP_TEXT.paused, tone: 'held' };
  }

  // Its reviewer waits for the supervisor to send it back to check what was handed in since.
  function toCheck(step: string): boolean {
    const found = real.get(step);
    const row = rows.get(step);
    if (found?.state !== 'blocked' || row?.agentId == null || row.status === 'blocked')
      return false;
    const on = carnet.agents.byId(row.agentId)?.blockedOn;
    return [...real.values()].some(
      (one) =>
        one.step.id === found.step.loop?.back &&
        one.agent === on &&
        (one.state === 'held' || one.state === 'handed-in'),
    );
  }

  // A round its loop sent back, until the step hands in again.
  function sentBack(row: PlanJobStep): JobStepView | undefined {
    if (row.status !== 'running') return undefined;
    return [...real.values()].find(
      ({ step, round, state }) =>
        step.loop?.back === row.step.id && round > 0 && !SETTLED.has(state),
    );
  }

  return (view: JobStepView): JobStepView => {
    const id = view.step.id;
    const now = real.get(id);
    const row = rows.get(id);
    if (!now || !row) return view;
    const asked =
      now.agent !== null && current.get(now.agent) === id
        ? items.find((item) => item.agent === now.agent)
        : undefined;
    let live = base(now, row, asked);
    const looper = sentBack(row);
    if (looper) {
      const word = live.text === STEP_TEXT.work ? sentBackText : live.text;
      live = {
        ...live,
        text: stepRoundText(word, looper.round, rows.get(looper.step.id)?.step.loop?.rounds),
      };
    }
    const offered = choices(id, row, asked);
    const { state, waitsOn, move, agent, round } = now;
    return {
      ...view,
      state,
      waitsOn,
      move,
      agent,
      round,
      live: { ...live, ...(offered.length > 0 ? { choices: offered } : {}) },
    };
  };
}

export function liveSteps(
  carnet: Carnet,
  session: string,
  job: number,
  views: readonly JobStepView[],
  host: StepLiveHost,
): JobStepView[] {
  return views.map(stepReader(carnet, session, job, host));
}

export interface LiveAmendment {
  views: JobStepView[];
  note: string;
}

/** The steps of a version that waits beside the approved ones, each marked where it differs. */
export function liveAmendment(
  carnet: Carnet,
  session: string,
  held: readonly PlanJobStep[],
  version: number,
  written: readonly Step[],
  views: readonly JobStepView[],
  host: StepLiveHost,
): LiveAmendment {
  const before = new Map(held.map((one) => [one.step.id, one]));
  const kept = keptSteps(held, written);
  const read = stepReader(carnet, session, held[0]!.job, host);
  let changed = 0;
  let added = 0;
  const marked = views.map((view): JobStepView => {
    const id = view.step.id;
    if (!before.has(id)) {
      added += 1;
      return {
        ...view,
        change: stepAddedText(version),
        live: { text: STEP_TEXT.added, tone: 'next', why: STEP_WHY.added },
      };
    }
    if (kept.has(id)) return read(view);
    changed += 1;
    return { ...read(view), change: stepChangedText(version) };
  });
  const ids = new Set(written.map((step) => step.id));
  const removed = held.filter((one) => !ids.has(one.step.id)).map((one) => one.step.title);
  return { views: marked, note: amendmentText(version, changed, added, removed) };
}
