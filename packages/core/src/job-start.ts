import { isDeepStrictEqual } from 'node:util';
import { type FrozenStep, JOB_TITLE_MAX, type ProviderData } from '@rucher/carnet';
import {
  type DestinationInput,
  type DestinationView,
  type Handover,
  type JobStartResult,
  RucherError,
  type StepProblem,
} from '@rucher/protocol';
import { jobNeedsServerText, jobStartedText, renderMainContext } from '@rucher/render';
import { stringify } from 'yaml';
import { type AgentEffect, runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { jobDestinationView } from './destination-views.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';
import { jobLeader, startLeader } from './orchestrator.ts';
import { DEFAULT_HARNESS } from '@rucher/protocol';
import { servedHarness } from './harnesses/served.ts';
import { noRepoFor } from './no-repo.ts';
import { resolvePlan } from './plan-check.ts';
import { confirmPlan } from './scheduler.ts';
import type { StepRunHost } from './step-run.ts';

export interface JobStartRequest {
  title: string;
  steps: readonly unknown[];
  // The words of the person who asked for it, kept as claimed.
  handover: Handover;
  // What an orchestrator is told when its harness cannot fork the session.
  brief?: string | undefined;
  host?: StepRunHost | undefined;
  // Where the job is to deliver; one already open under this title keeps its own.
  destination?: DestinationInput | undefined;
}

export interface JobStarted {
  result: JobStartResult;
  // What the tool that asked reads; none when refused.
  text?: string | undefined;
  effects: AgentEffect[];
}

// The check of a plan's block, on the block these steps would be written as.
function checkSteps(
  carnet: Carnet,
  session: string,
  steps: readonly unknown[],
  host: StepRunHost,
  destination: ProviderData | undefined,
): { frozen: FrozenStep[]; problems: StepProblem[]; warnings: StepProblem[] } {
  const block = `\`\`\`yaml\n${stringify({ steps }, { lineWidth: 0 })}\`\`\`\n`;
  const { result, steps: frozen } = resolvePlan(
    carnet,
    session,
    block,
    host,
    undefined,
    destination,
  );
  // The lines are those of a text the caller never wrote.
  const unplaced = (list: readonly StepProblem[] = []) =>
    list.map(({ line: _line, ...problem }) => problem);
  const warnings = unplaced(result.warnings);
  const problems = unplaced(result.problems);
  // A list with no field of a step reads as somebody else's.
  if (!frozen.length && !problems.length) {
    const fix = 'give each step an id, a title, a kind or preset, and a brief';
    problems.push({ step: null, field: 'steps', message: 'has no step', fix });
  }
  return { frozen, problems, warnings };
}

// The same call again: the open job of this title holds these very steps. One title names one open
// job, so other work under it is refused.
function openedAlready(
  carnet: Carnet,
  session: string,
  title: string,
  steps: readonly FrozenStep[],
): { id: number; title: string } | undefined {
  const plain = (list: readonly FrozenStep[]) =>
    JSON.parse(JSON.stringify(list.map(({ written }) => written))) as unknown;
  const named = carnet.jobs
    .list(session, 'open')
    .filter((job) => job.title.toLowerCase() === title.toLowerCase());
  const same = named.find((job) =>
    isDeepStrictEqual(plain(carnet.steps.frozen(job.id)), plain(steps)),
  );
  if (same || !named.length) return same;
  const [job] = named;
  throw new RucherError(
    'JOB_TITLE_TAKEN',
    `Job ${job!.id} is already named "${job!.title}" and holds other steps: give other work another title`,
  );
}

export interface JobDestination {
  job: number;
  title: string;
  // Absent: the main folder.
  view?: DestinationView | undefined;
  changed: boolean;
  kept: string[];
}

/** Changes where an open job delivers, back to the main folder when none is given. */
export function setJobDestination(
  carnet: Carnet,
  session: string,
  id: number,
  input: DestinationInput | undefined,
): JobDestination {
  if (!runsAgents(carnet, session)) {
    throw new RucherError('INTERFACE_MISMATCH', jobNeedsServerText);
  }
  const { title, state } = carnet.jobs.require(session, id);
  if (state !== 'open') throw new RucherError('JOB_NOT_FOUND', `No open job ${id} in this session`);
  const { changed, kept } = WORKSPACE_PROVIDER.retarget(carnet, session, id, input);
  const view = jobDestinationView(carnet, session, id);
  return { job: id, title, view, changed, kept };
}

/** Opens a job from steps the session wrote, as the approval of a plan would. */
export function startJob(carnet: Carnet, session: string, request: JobStartRequest): JobStarted {
  if (!runsAgents(carnet, session)) {
    throw new RucherError('INTERFACE_MISMATCH', jobNeedsServerText);
  }
  const title = request.title.replace(/\s+/g, ' ').trim();
  if (!title || title.length > JOB_TITLE_MAX) {
    throw new RucherError('INVALID_INPUT', `A job title has 1 to ${JOB_TITLE_MAX} characters`);
  }
  // It would read as a job's number.
  if (/^\d+$/.test(title)) throw new RucherError('INVALID_INPUT', 'A job title needs a word');
  const open = carnet.jobs
    .list(session, 'open')
    .find((job) => job.title.toLowerCase() === title.toLowerCase());
  const asked = request.destination;
  const { frozen, problems, warnings } = checkSteps(
    carnet,
    session,
    request.steps,
    request.host ?? {},
    open?.destination ?? (asked && { name: asked.name, ...(asked.from && { from: asked.from }) }),
  );
  const noted = warnings.length ? { warnings } : {};
  if (problems.length) return { result: { problems, ...noted }, effects: [] };

  const noRepo = noRepoFor(carnet, frozen, 'start the job again');
  if (noRepo) throw new RucherError('ISOLATION_REQUIRED', noRepo);

  const known = openedAlready(carnet, session, title, frozen);
  const brief = request.brief?.trim();
  const { harness } = carnet.sessions.require(session);
  const forks = servedHarness(harness ?? DEFAULT_HARNESS)?.forks ?? true;
  if (known === undefined && frozen.length > 1 && !forks && !brief) {
    throw new RucherError(
      'MISSION_REQUIRED',
      'The orchestrator of this job does not see the conversation: pass a brief',
    );
  }
  // Before anything is written: a destination that cannot be honoured opens no job.
  const aim =
    asked && WORKSPACE_PROVIDER.aim(carnet, session, { job: known?.id, destination: asked });
  try {
    const job = known?.id ?? carnet.jobs.open(session, title).id;
    aim?.record(job);
    const effects: AgentEffect[] = [];
    if (known === undefined) {
      // No agent wrote them: a number no agent bears keeps them apart, job by job.
      carnet.steps.setPlan(session, job, -job, frozen);
      carnet.jobs.claim(session, job, request.handover);
      confirmPlan(carnet, session, job);
      if (frozen.length > 1) {
        const leader = startLeader(carnet, session, job, request.handover, brief);
        effects.push({ type: 'launch', agent: leader.id });
      }
    }
    const lead = jobLeader(carnet, session, job)?.name;
    const line = {
      job,
      title: known?.title ?? title,
      steps: frozen.length,
      ...(lead ? { lead } : {}),
    };
    if (known === undefined) {
      // The answer tells the launch: the line only marks the job as one to follow.
      const item = carnet.mainContext.enqueue(session, { kind: 'job.launched', data: line });
      carnet.mainContext.deliver(session, 'tool', [item.id]);
      carnet.mainContext.setText(session, item.id, renderMainContext([item]).lines[0]!);
    }
    return {
      result: {
        job,
        title: line.title,
        lead: carnet.jobs.require(session, job).owner,
        steps: carnet.steps.views(session, job),
        ...noted,
      },
      text: jobStartedText(line, { again: known !== undefined, warnings }),
      effects,
    };
  } catch (error) {
    aim?.discard();
    throw error;
  }
}
