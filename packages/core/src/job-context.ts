import { isDeepStrictEqual } from 'node:util';
import type { Agent, JobStep, MainContextItem } from '@rucher/carnet';
import type { JobEndedLine, JobStepLine } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { ledJob } from './orchestrator.ts';

// What a session reads of the jobs it opened or approved: each finished step or loop, then the end,
// and either again once it no longer stands. It is read from the steps when the session takes its
// lines, so a restart loses nothing.

const LAUNCHES: readonly string[] = ['plan.approved', 'job.launched'];
const TOLD = [...LAUNCHES, 'job.step', 'job.ended'];

const SETTLED: ReadonlySet<string> = new Set(['applied', 'done', 'skipped']);

type Changes = JobStepLine['changes'];

// A plan approved by an earlier version names no job: its agent's is taken.
function jobOfLine(carnet: Carnet, item: MainContextItem): number | undefined {
  const { job } = (item.data ?? {}) as { job?: number };
  if (job !== undefined || item.agentId === null) return job;
  return carnet.agents.byId(item.agentId)?.job ?? undefined;
}

/** The steps tied by a loop go together, under the last of them. */
function units(rows: readonly JobStep[]): JobStep[][] {
  const byBack = new Map<string, JobStep[]>();
  const headOf = (row: JobStep) => row.step.loop?.back ?? row.step.id;
  for (const row of rows) byBack.set(headOf(row), [...(byBack.get(headOf(row)) ?? []), row]);
  return [...byBack.values()];
}

const agentOf = (carnet: Carnet, row: JobStep): Agent | undefined =>
  row.agentId === null ? undefined : carnet.agents.byId(row.agentId);

// What the agent did while the step was its own: a promotion starts its next one.
export function changesOf(carnet: Carnet, rows: readonly JobStep[], row: JobStep): Changes {
  const agent = agentOf(carnet, row);
  if (!agent) return undefined;
  const own = rows.filter((one) => one.agentId === agent.id);
  const spans: string[][] = [[]];
  const types = ['promoted', 'applied', 'committed', 'pr', 'unapplied'] as const;
  for (const type of carnet.events.typesOf(agent.id, types)) {
    if (type === 'promoted') spans.push([]);
    else spans.at(-1)!.push(type);
  }
  const at = own.indexOf(row);
  const last = spans.at(-own.length + at)?.at(-1);
  if (last === 'committed' || last === 'pr') return 'committed';
  if (last === 'applied') return 'applied';
  if (last === 'unapplied') return 'not applied';
  // An earlier step of it: what it left unapplied went on with the next.
  if (at < own.length - 1) return undefined;
  if (agent.status === 'test') return 'applied';
  return agent.isolatedSpace && !agent.nothingToApply ? 'not applied' : undefined;
}

// The least advanced of what its steps wrote.
const least = (found: readonly Changes[]): Changes =>
  (['not applied', 'applied', 'committed'] as const).find((one) => found.includes(one));

const openFindings = (carnet: Carnet, agent: Agent) =>
  carnet.findings.list(agent.session, agent.name, 'open').length;

function agentsOf(carnet: Carnet, rows: readonly JobStep[]): Agent[] {
  const found = new Map(rows.flatMap((row) => agentOf(carnet, row) ?? []).map((a) => [a.id, a]));
  return [...found.values()];
}

function stepLine(
  carnet: Carnet,
  job: { id: number; title: string },
  rows: readonly JobStep[],
  unit: readonly JobStep[],
): JobStepLine {
  const looper = unit.findLast((row) => row.step.loop) ?? unit.at(-1)!;
  const settled = unit.every(({ status }) => SETTLED.has(status));
  const skipped = unit.filter(({ status }) => status === 'skipped');
  const kept = unit.filter(({ status }) => status !== 'skipped');
  const shown = kept.length ? kept : unit;
  const done = kept.length ? 'done' : 'skipped';
  return {
    job: job.id,
    title: job.title,
    step: looper.step.id,
    steps: shown.map(({ step }) => step.id),
    skipped: kept.length ? skipped.map(({ step }) => step.id) : [],
    what: `"${shown[0]!.step.title}"`,
    state: settled ? done : 'reopened',
    rounds: looper.round,
    changes:
      settled && !kept.length ? undefined : least(unit.map((row) => changesOf(carnet, rows, row))),
    findings: agentsOf(carnet, unit).reduce((sum, agent) => sum + openFindings(carnet, agent), 0),
  };
}

function endedLine(
  carnet: Carnet,
  job: { id: number; title: string },
  rows: readonly JobStep[],
): JobEndedLine {
  const agents = agentsOf(carnet, rows);
  // As of the last step each agent did.
  const changes = new Map(
    agents.map((agent) => {
      const last = rows.findLast((row) => row.agentId === agent.id)!;
      return [agent.name, changesOf(carnet, rows, last)];
    }),
  );
  const changed = (state: Changes) =>
    [...changes].filter(([, found]) => found === state).map(([name]) => name);
  const open = [
    ...rows.flatMap(({ status, step }) =>
      status === 'skipped' ? [`step ${step.id} skipped`] : [],
    ),
    ...changed('not applied').map((name) => `${name} not applied`),
    ...agents.flatMap((agent) => {
      const findings = openFindings(carnet, agent);
      const questions = carnet.questions.list(agent.session, agent.name, true).length;
      return [
        ...(findings ? [`${findings} findings of ${agent.name}`] : []),
        ...(questions ? [`${questions} questions of ${agent.name}`] : []),
      ];
    }),
  ];
  return {
    job: job.id,
    title: job.title,
    done: rows.filter(({ status }) => status !== 'skipped').length,
    total: rows.length,
    applied: changed('applied'),
    committed: changed('committed'),
    open,
  };
}

// What of a step's line a later one has to correct.
const standing = ({ state, changes, steps, skipped }: JobStepLine) => ({
  state,
  changes,
  steps,
  skipped,
});

/** Queues what the jobs a session follows have finished, or undone, since it was last told. */
export function noteJobs(carnet: Carnet, session: string): void {
  const lines = carnet.mainContext
    .list(session, { kinds: TOLD })
    .toReversed()
    .map((line) => ({ ...line, job: jobOfLine(carnet, line) }));
  const jobs = new Set(lines.flatMap(({ job }) => job ?? []));
  for (const id of jobs) {
    const frozen = new Set(carnet.steps.frozen(id).map(({ step }) => step.id));
    if (frozen.size === 0) continue;
    const rows = carnet.steps.list(id).filter(({ step }) => frozen.has(step.id));
    const own = lines.filter((line) => line.job === id);
    const job = carnet.jobs.require(session, id);
    for (const unit of units(rows)) {
      const data = stepLine(carnet, job, rows, unit);
      const last = own.findLast(
        (line) => line.kind === 'job.step' && (line.data as JobStepLine).step === data.step,
      )?.data as JobStepLine | undefined;
      // Only what was told as finished can stop being so.
      if (!last && data.state === 'reopened') continue;
      if (last && isDeepStrictEqual(standing(last), standing(data))) continue;
      carnet.mainContext.enqueue(session, { kind: 'job.step', data });
    }
    if (!rows.every(({ status }) => SETTLED.has(status))) continue;
    const data = endedLine(carnet, job, rows);
    const launched = own.findLast((line) => LAUNCHES.includes(line.kind))!.id;
    const ended = own.findLast((line) => line.kind === 'job.ended' && line.id > launched);
    const undone =
      ended &&
      own.some(
        (line) =>
          line.id > ended.id &&
          line.kind === 'job.step' &&
          (line.data as JobStepLine).state === 'reopened',
      );
    // A new name alone is not told again.
    const told = ended && { ...(ended.data as JobEndedLine), title: data.title };
    if (told && !undone && isDeepStrictEqual(told, data)) continue;
    carnet.mainContext.enqueue(session, { kind: 'job.ended', data });
  }
}

// Whether a job line still to be read says what an apply line does.
function toldByJob(
  carnet: Carnet,
  pending: readonly MainContextItem[],
  agentId: number,
  state: string,
): boolean {
  const job = carnet.agents.byId(agentId)?.job;
  if (job == null) return false;
  const rows = carnet.steps.list(job);
  const own = new Set(rows.filter((row) => row.agentId === agentId).map(({ step }) => step.id));
  return pending.some((line) => {
    if (line.kind !== 'job.step') return false;
    const data = line.data as JobStepLine;
    return data.job === job && data.changes === state && data.steps.some((id) => own.has(id));
  });
}

// What a job's lines already say. The orchestrator of a job keeps reading them.
export function dropMerged(carnet: Carnet, session: string): void {
  const pending = carnet.mainContext.pending(session);
  for (const item of pending) {
    const { kind, agentId } = item;
    let merged = kind === 'step.started' || kind === 'step.skipped';
    if (kind === 'apply.moved' && agentId !== null) {
      const { state } = item.data as { state: string };
      merged =
        (state === 'applied' || state === 'committed') &&
        toldByJob(carnet, pending, agentId, state);
    }
    if (merged && ledJob(carnet, session, item) === undefined) {
      carnet.mainContext.drop(session, item.id);
    }
  }
}
