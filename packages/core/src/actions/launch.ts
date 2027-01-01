import {
  type AgentMode,
  type ChainStep,
  type LaunchBrief,
  type LaunchBriefInput,
  LaunchBriefSchema,
  type DeliverInput,
  type DestinationInput,
  type Effort,
  type LaunchSources,
  type Level,
  type ModelInfo,
  type PresetSnapshot,
  type RunSources,
  RucherError,
  type SpecLaunch,
  type MethodParams,
} from '@rucher/protocol';
import { type KindDefinition, kindDefOf } from '@rucher/protocol';
import { type Attachment, type AttachmentInput, type ProviderData, kindWord } from '@rucher/carnet';
import {
  type Agent,
  type AgentOrigin,
  agentAccess,
  agentMode,
  agentTarget,
  deliverablesOf,
  keptLevel,
  KIND_REQUIRED,
  mayProduce,
  type PromoteAgentInput,
  type StartAgentInput,
} from '@rucher/carnet';
import type { Carnet, ClosedAgent } from '../carnet.ts';
import { reviewTargetRepos, reviewTargetText } from '../review-target.ts';
import { outsideCopy, refuseOutsideCopy } from '../data-home.ts';
import { requireUntakenFindings } from './fix-proposals.ts';
import { findJob, jobOf, joinedJob } from '../jobs.ts';
import { approvePlan } from '../plans.ts';
import type { StepRunHost } from '../step-run.ts';
import {
  type LaunchPreset,
  launchPreset,
  presetMode,
  presetSnapshot,
  runPreset,
} from '../launch-preset.ts';
import { launchDocument, suggestAgentName } from '../launch-suggest.ts';
import { allowedOfSession, launchConfig } from '../config.ts';
import { harnessCatalogue } from '../harnesses/served.ts';
import { chooseRun, requireRun, type RunChoice } from '@rucher/config';
import { jobOwner } from '../gestures.ts';
import type { Harness } from '@rucher/config';
import { kindBases } from '@rucher/config';
import {
  copyFile,
  exists,
  mkdir,
  notesDirectory,
  reportPath,
  reportsDirectory,
} from '@rucher/system';
import { withMission } from '../brief.ts';
import { currentProposalVersion } from '../destination-views.ts';
import { keptReportPath } from '../report.ts';
import { freeSandbox } from '../sandbox.ts';
import { type StepChain } from '@rucher/carnet';
import {
  handedOn,
  loopSpent,
  planChainStart,
  requireNotHeld,
  type RunStep,
  runStepOf,
} from '../chain-steps.ts';
import { requireOpenAgent } from './agents.ts';
import { withDeliver } from '../code/deliver.ts';
import { destinationOf } from '../code/destination.ts';
import { providerData } from '../code/provider-data.ts';
import { type AgentEffect, promotionMessage, runsAgents } from '../agent-runtime.ts';
import { compactWhen, kindRoot } from '../notes.ts';
import { WORKSPACE_PROVIDER } from '../domains.ts';
import type { Aim, ProvidedWorkspace } from '../workspace-provider.ts';
import { baseCommitOf, type EffortReport, planWorkMission, taskLabel } from '@rucher/render';
import { refuseWithoutRepo } from '../no-repo.ts';
import {
  keepSpecJob,
  SPEC_KIND,
  specJob,
  type SpecJob,
  specMission,
  specName,
  refuseSecondSpecAgent,
} from '../spec-job.ts';

export interface CreateAgentInput {
  name?: string | undefined;
  task?: string | undefined;
  kind?: string | undefined;
  // Sets the kind, run, mode and way of working that the launch leaves out.
  preset?: string | undefined;
  // Set when the launch is cold because the session cannot fork: why, and the mode asked for.
  noFork?: { reason: string; asked?: AgentMode | undefined } | undefined;
  // The models the harness offers, to tell an alias from another model.
  models?: readonly ModelInfo[] | undefined;
  // Why the session cannot fork, whatever the mode asked here: a plan approved by this launch.
  forkUnavailable?: string | null | undefined;
  // The steps after `kind`.
  then?: readonly ChainStep[] | undefined;
  // A job's number, an open one's name, or the name of a new one.
  job?: number | string | undefined;
  target?: string | undefined;
  baseCommit?: string | undefined;
  // The path of the isolated space, or false: an isolated kind the human allows to run without one.
  isolated?: string | false | undefined;
  // True: a folder made for this agent.
  sandbox?: string | true | undefined;
  cold?: boolean | undefined;
  fork?: boolean | undefined;
  model?: string | undefined;
  harness?: Harness | undefined;
  effort?: string | undefined;
  // The job owner's pick, when nothing else names a run and run.allowed is set.
  pick?: { harness?: Harness | undefined; model?: string | undefined } | undefined;
  // A promotion that starts a new agent: keep this run when run.allowed acts.
  keep?: { harness?: Harness | undefined; model?: string | undefined } | undefined;
  level?: Level | undefined;
  // The efforts a model takes, when the harness lists them.
  efforts?: ((model: string) => readonly string[]) | undefined;
  mission?: string | undefined;
  why?: string | undefined;
  done?: string | undefined;
  budget?: LaunchBriefInput['budget'];
  attachments?: readonly AttachmentInput[] | undefined;
  deliver?: DeliverInput | undefined;
  // Where the job delivers, instead of the default.
  destination?: DestinationInput | undefined;
  // The workspace repo the server makes the isolated space from, when there are several.
  repo?: string | undefined;
  // The agent this new one takes over from.
  origin?: AgentOrigin | undefined;
  // The ready launch proposal this launch carries out.
  proposal?: number | undefined;
  proposalVersion?: string | undefined;
  // Not taken from the proposal.
  cleared?: MethodParams<'agent.create'>['cleared'];
  // The spec folder a spec-index agent writes the index of.
  spec?: SpecLaunch | undefined;
}

export interface CreateResult {
  agent: Agent;
  cold: boolean;
  run: RunChoice;
  // An effort set aside because the model does not take it.
  ignoredEffort?: Effort | undefined;
  // An effort asked for a fork the interface cannot set it on.
  unappliedEffort?: { effort: Effort; source: string } | undefined;
  // Why the agent runs on what it does.
  sources: RunSources;
  step?: RunStep | undefined;
  // Set for a preset launch.
  preset?: { name: string; sources: LaunchSources } | undefined;
  warnings?: string[] | undefined;
  // Where the report is kept; none outside a workspace.
  reportPath?: string | undefined;
  effects: AgentEffect[];
}

// The budget's words are read here, for every way in.
function givenBrief(input: {
  why?: string | undefined;
  done?: string | undefined;
  budget?: LaunchBriefInput['budget'];
}): LaunchBrief | undefined {
  const parsed = LaunchBriefSchema.safeParse({
    why: input.why?.trim() || undefined,
    done: input.done?.trim() || undefined,
    budget: input.budget,
  });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `budget: ${issue.message}`);
    throw new RucherError('INVALID_INPUT', problems.join('; '));
  }
  const { why, done, budget } = parsed.data;
  const limits = budget?.tokens !== undefined || budget?.timeout !== undefined;
  if (!why && !done && !limits) return undefined;
  return { why, done, ...(limits ? { budget } : {}) };
}

// A document that names a piece of a spec is one of the brief's refs.
function splitSpecRefs(
  carnet: Carnet,
  session: string,
  inputs: CreateAgentInput['attachments'],
): { attachments: CreateAgentInput['attachments']; specRefs: string[] } {
  const specRefs: string[] = [];
  const problems: string[] = [];
  const specs = carnet.specs.open(session);
  const attachments = inputs?.flatMap((input): NonNullable<typeof inputs> => {
    if (input.type !== 'doc') return [input];
    const { ref, file } = launchDocument(specs, input.path);
    if (ref === undefined) return [{ ...input, path: file }];
    const problem = input.lines
      ? `${ref} is a piece of a spec, which takes no lines`
      : specs.problem(ref);
    if (problem) problems.push(problem);
    else specRefs.push(ref);
    return [];
  });
  if (problems.length > 0) throw new RucherError('SPEC_NOT_FOUND', problems.join('\n'));
  return { attachments, specRefs };
}

const LEAD_FIX =
  'A fix launched outside the plan, while a spec is attached, says what it is about: pass the step as target (its id or its agent), or attach the spec pieces as doc documents, or pass target none';

interface Subject {
  target: string | undefined;
  // Of a named step that cannot be the agent's target.
  refs: readonly string[];
  // A step, or that none applies.
  said: boolean;
}

// An orchestrator's target may also name a step of its job or that step's agent, or say none.
function subjectOf(
  carnet: Carnet,
  session: string,
  job: number | undefined,
  target: string | undefined,
  definition: KindDefinition,
): Subject {
  const given = { target, refs: [], said: false };
  if (!target) return given;
  const none = { target: undefined, refs: [], said: true };
  // The job's own step before an agent: the name may be that of another job's.
  const row =
    job === undefined ? undefined : carnet.steps.list(job).find(({ step }) => step.id === target);
  if (row) {
    const holder = row.agentId === null ? undefined : carnet.agents.byId(row.agentId);
    return definition.target !== 'none' && holder
      ? { ...none, target: holder.name }
      : { ...none, refs: carnet.steps.refs(job!, target) };
  }
  const agent = carnet.agents.get(session, target);
  if (!agent) return target === 'none' ? none : given;
  if (definition.target !== 'none' || !isAboutStep(carnet, session, agent)) return given;
  return { ...none, refs: carnet.agents.taskBrief(agent).refs ?? [] };
}

// Whether the agent, or the one it works on, is on a step or carries spec pieces.
function isAboutStep(carnet: Carnet, session: string, agent: Agent | undefined): boolean {
  const about = (one: Agent): boolean => {
    const { goal, formerGoal, refs } = carnet.agents.taskBrief(one);
    return !!(goal || formerGoal || refs);
  };
  if (!agent) return false;
  const target = agentTarget(agent.target);
  const other = target ? carnet.agents.get(session, target) : undefined;
  return about(agent) || (!!other && about(other));
}

function refuseLeadFix(
  carnet: Carnet,
  session: string,
  subject: Subject,
  attachments: CreateAgentInput['attachments'],
): void {
  if (subject.said || !carnet.specs.folders(session).length) return;
  const named = (agent: string | number) =>
    typeof agent === 'number' ? carnet.agents.byId(agent) : carnet.agents.get(session, agent);
  const about =
    (!!subject.target && isAboutStep(carnet, session, named(subject.target))) ||
    attachments?.some(
      (one) => one.type === 'findings' && isAboutStep(carnet, session, named(one.review)),
    );
  if (!about) throw new RucherError('INVALID_INPUT', LEAD_FIX);
}

// What was made for a launch that then failed goes with it.
function withSpace<T>(
  aim: Aim | undefined,
  provide: () => ProvidedWorkspace | undefined,
  run: (made: ProvidedWorkspace | undefined) => T,
): T {
  let made: ProvidedWorkspace | undefined;
  try {
    made = provide();
    return run(made);
  } catch (error) {
    made?.discard();
    aim?.discard();
    throw error;
  }
}

// Where a launch in this job delivers. A destination that cannot be honoured is refused before
// anything is written, never ignored.
function aimFor(
  carnet: Carnet,
  session: string,
  {
    job,
    destination,
    definition,
    isolated,
    baseCommit,
  }: {
    job: number | undefined;
    destination?: DestinationInput | undefined;
    definition: KindDefinition;
    isolated?: string | false | undefined;
    baseCommit?: string | undefined;
  },
): Aim | undefined {
  const held = job !== undefined && carnet.jobs.require(session, job).destination;
  if (!destination && !held) return undefined;
  const needed = WORKSPACE_PROVIDER.needed(definition);
  const path = typeof isolated === 'string';
  if (!runsAgents(carnet, session)) {
    if (!destination && !needed && !path) return undefined;
    throw new RucherError('INVALID_INPUT', 'A destination needs the agents of a server session');
  }
  const elsewhere =
    path || (needed && isolated === false)
      ? 'isolated'
      : needed && baseCommit
        ? 'base_commit'
        : undefined;
  if (elsewhere) {
    throw new RucherError(
      'INVALID_INPUT',
      `The job has its own destination, which the server starts the agent from: leave ${elsewhere} out`,
    );
  }
  return WORKSPACE_PROVIDER.aim(carnet, session, { job, destination });
}

function fromProposal(carnet: Carnet, session: string, input: CreateAgentInput): CreateAgentInput {
  if (input.proposal === undefined) return input;
  const { fields: kept, problem } = carnet.launchProposals.requireReady(session, input.proposal);
  if (!kept) return input;
  if (!(input.kind ?? input.preset ?? kept.kind ?? kept.preset) && problem) {
    throw new RucherError('INVALID_INPUT', problem);
  }
  const read = input.proposalVersion;
  if (read !== undefined && read !== currentProposalVersion(carnet, session, kept)) {
    throw new RucherError(
      'LAUNCH_PROPOSAL_CHANGED',
      `The session changed launch proposal ${input.proposal}, or where its job delivers, since it was read: check it, then launch again`,
    );
  }
  const stored = { ...kept };
  for (const field of input.cleared ?? []) delete stored[field];
  requireUntakenFindings(carnet, session, input.proposal, stored);
  const mode = input.cold || input.fork ? undefined : stored.mode;
  return {
    ...input,
    name: input.name || stored.name,
    task: input.task || stored.task,
    kind: input.kind ?? stored.kind,
    preset: input.preset ?? stored.preset,
    then: input.then ?? stored.then,
    job: input.job ?? stored.job,
    target: input.target ?? stored.target,
    harness: input.harness ?? stored.harness,
    model: input.model ?? stored.model,
    effort: input.effort ?? stored.effort,
    mission: input.mission ?? stored.mission,
    why: input.why ?? stored.why,
    done: input.done ?? stored.done,
    budget: input.budget ?? stored.budget,
    attachments: input.attachments ?? stored.attachments,
    deliver: input.deliver ?? stored.deliver,
    destination: input.destination ?? stored.destination,
    level: input.level ?? stored.level,
    repo: input.repo ?? stored.repo,
    cold: input.cold ?? (mode === 'cold' ? true : undefined),
    fork: input.fork ?? (mode === 'fork' ? true : undefined),
  };
}

// What a preset launch leaves to the server: the kind, and a name and label from the mission.
function withPreset(
  carnet: Carnet,
  session: string,
  input: CreateAgentInput,
  preset: LaunchPreset,
): CreateAgentInput {
  if (!runsAgents(carnet, session)) {
    throw new RucherError('INVALID_INPUT', 'A preset launches in a server session only');
  }
  const mission = input.mission?.trim();
  if (!mission && !input.task) {
    throw new RucherError('MISSION_REQUIRED', `Preset ${preset.name} needs a mission`);
  }
  const taken = new Set([
    ...carnet.agents.list(session).map((agent) => agent.name),
    ...carnet.launchProposals.open(session).flatMap((proposal) => proposal.fields?.name ?? []),
  ]);
  const name =
    input.name ||
    suggestAgentName(mission ?? input.task!, carnet.kinds(), taken) ||
    carnet.agents.successorName(session, preset.name);
  return { ...input, name, kind: input.kind ?? preset.kind };
}

function refuseSpaceOutsideCopy(
  carnet: Carnet,
  name: string,
  space: string | null | undefined,
): void {
  if (space) refuseOutsideCopy(outsideCopy(carnet, `the worktree of ${name}`, space));
}

export function create(
  carnet: Carnet,
  session: string,
  input: CreateAgentInput,
  byLead = false,
): CreateResult {
  input = fromProposal(carnet, session, input);
  const preset = input.preset ? launchPreset(carnet, input.preset) : undefined;
  if (preset) input = withPreset(carnet, session, input, preset);
  if (input.spec) {
    const { folder } = input.spec;
    input = {
      ...input,
      name: input.name || specName(carnet, session, folder),
      task: input.task || `Index ${folder}`,
    };
  }
  const task = input.task || (input.mission?.trim() ? taskLabel(input.mission) : undefined);
  if (!input.name || !task) {
    throw new RucherError('INVALID_INPUT', 'name and a task or a mission are required');
  }
  input = { ...input, task };
  const named = input as CreateAgentInput & { name: string; task: string };
  const chainStart = planChainStart(carnet, session, named);
  const step = chainStart?.links[chainStart.index];
  const kind = step?.kind ?? named.kind ?? (named.spec ? SPEC_KIND : undefined);
  if (!kind) throw new RucherError('INVALID_KIND', KIND_REQUIRED);
  const definition = carnet.kindDefinition(kind);
  const server = runsAgents(carnet, session);
  const chainJob = chainStart && 'job' in chainStart.chain ? chainStart.chain.job : undefined;
  const said = launchSubject(carnet, session, named, definition, chainJob, byLead);
  const aim = aimFor(carnet, session, {
    job: joinedJob(carnet, session, {
      job: chainJob ?? named.job,
      name: named.name,
      task,
      previous: chainStart?.previous,
      origin: named.origin,
      target: said.subject.target,
      attachments: said.attachments,
    }),
    destination: named.destination,
    definition,
    isolated: named.isolated,
    baseCommit: named.baseCommit,
  });
  const provide = () => {
    if (named.isolated !== undefined || !WORKSPACE_PROVIDER.needed(definition)) return undefined;
    const place = {
      name: named.name,
      kind,
      base: named.baseCommit,
      repo: named.repo,
      deliver: named.deliver,
      aim,
    };
    if (!server) {
      throw new RucherError(
        'ISOLATION_REQUIRED',
        WORKSPACE_PROVIDER.required(carnet, session, place),
      );
    }
    return WORKSPACE_PROVIDER.provide(carnet, session, place);
  };
  return withSpace(aim, provide, (made) => {
    const created = createAgent(carnet, session, named, {
      kind,
      definition,
      chainStart,
      preset,
      isolatedSpace: made?.path ?? (named.isolated || undefined),
      // A given name may move: what it resolved to is kept.
      providerData: providerData(made?.data, made ? undefined : named.baseCommit),
      destination: aim?.name,
      server,
      byLead,
      said,
    });
    aim?.record(created.agent.job!);
    // Its own findings attachment may have marked it already.
    if (
      named.proposal !== undefined &&
      carnet.launchProposals.require(session, named.proposal).status === 'ready'
    )
      carnet.launchProposals.launched(session, named.proposal, created.agent.id);
    return created;
  });
}

// The server writes the brief from the folder as it is, ahead of anything the launch adds.
function specLaunch(
  carnet: Carnet,
  session: string,
  input: CreateAgentInput,
  definition: KindDefinition,
): { job: SpecJob; mission: string } | undefined {
  if (definition.root !== SPEC_KIND) {
    if (input.spec) {
      throw new RucherError('INVALID_INPUT', `spec only goes with the kind ${SPEC_KIND}`);
    }
    return undefined;
  }
  if (!input.spec) {
    throw new RucherError(
      'INVALID_INPUT',
      `${SPEC_KIND} needs spec: { folder }, the folder to index`,
    );
  }
  if (input.fork) throw new RucherError('INVALID_INPUT', `${SPEC_KIND} runs cold`);
  const job = specJob(carnet, input.spec);
  refuseSecondSpecAgent(carnet, job);
  return { job, mission: [specMission(job), input.mission?.trim()].filter(Boolean).join('\n\n') };
}

// What the launch is about: its documents, and its target as the server reads it.
function launchSubject(
  carnet: Carnet,
  session: string,
  input: CreateAgentInput,
  definition: KindDefinition,
  chainJob: number | undefined,
  byLead: boolean,
) {
  const { attachments, specRefs } = splitSpecRefs(carnet, session, input.attachments);
  const subject = byLead
    ? subjectOf(
        carnet,
        session,
        chainJob ?? (input.job === undefined ? undefined : findJob(carnet, session, input.job)),
        input.target,
        definition,
      )
    : { target: input.target, refs: [], said: false };
  return { attachments, specRefs, subject };
}

function createAgent(
  carnet: Carnet,
  session: string,
  input: CreateAgentInput & { name: string; task: string },
  resolved: {
    kind: string;
    definition: KindDefinition;
    chainStart: ReturnType<typeof planChainStart>;
    isolatedSpace: string | undefined;
    providerData: ProviderData | undefined;
    // The name of the job's destination.
    destination?: string | undefined;
    server: boolean;
    preset?: LaunchPreset | undefined;
    // The one a new agent takes over with its predecessor's work.
    carried?: PresetSnapshot | undefined;
    refs?: readonly string[] | undefined;
    byLead?: boolean | undefined;
    said?: ReturnType<typeof launchSubject> | undefined;
  },
): CreateResult {
  const workspace = carnet.workspace;
  const { kind, definition, chainStart, preset } = resolved;
  const spec = specLaunch(carnet, session, input, definition);
  if (spec) input = { ...input, mission: spec.mission };
  const chainJob = chainStart && 'job' in chainStart.chain ? chainStart.chain.job : undefined;
  const { attachments, specRefs, subject } =
    resolved.said ?? launchSubject(carnet, session, input, definition, chainJob, !!resolved.byLead);
  input = { ...input, target: subject.target };
  const refs = [...(resolved.refs ?? []), ...subject.refs, ...specRefs];
  refuseSpaceOutsideCopy(carnet, input.name, resolved.isolatedSpace);
  const step = chainStart?.links[chainStart.index];
  const kindDef = withDeliver(
    carnet,
    input.name,
    definition,
    resolved.isolatedSpace,
    input.deliver,
    resolved.destination,
  );
  // A step's loop sends back to its target, whatever the kind asks of one.
  const targeted = kindDef.target === 'required' || (!!chainStart && !!step?.loop);
  const target = input.target ?? (targeted ? chainStart?.previous?.name : undefined);
  if (target) requireNotHeld(carnet, session, target, `a new agent targeting it`);
  const launched = input.cold || input.fork;
  const written = step?.mode ?? preset?.mode;
  const cold =
    agentMode(kindDef, {
      cold: launched ? input.cold : written === 'cold',
      fork: launched ? input.fork : written === 'fork',
    }) === 'cold';
  const main = carnet.sessions.require(session);
  const parent = {
    harness: (main.harness ?? undefined) as Harness | undefined,
    model: main.model ?? undefined,
    effort: (main.effort ?? undefined) as Effort | undefined,
  };
  const said = {
    harness: input.harness,
    model: input.model,
    effort: input.effort as Effort | undefined,
  };
  // The claude-code interface starts a fork with the Agent call, which takes no effort.
  const asked = said.effort ?? step?.run?.effort;
  const noEffort = !cold && !resolved.server && !!asked && asked !== parent.effort;
  const owner = jobOwner(
    carnet,
    session,
    joinedJob(carnet, session, {
      job: input.job,
      name: input.name,
      task: input.task,
      previous: chainStart?.previous,
      origin: input.origin,
      target,
      attachments,
    }) ?? null,
  );
  const run = requireRun(
    chooseRun({
      kind,
      bases: kindBases(carnet.kinds(), kind),
      context: cold ? 'cold' : 'fork',
      said,
      step: step?.run,
      preset: preset && runPreset(preset),
      parent: cold ? undefined : parent,
      interface: main.interface,
      // A promotion that starts a new agent is still a promotion.
      config: launchConfig(carnet.env, carnet.workspace, cold && !input.origin),
      home: main.harness ?? undefined,
      catalogue: harnessCatalogue(main, {
        models: input.models,
        efforts: noEffort ? undefined : input.efforts,
      }),
      pick: input.pick,
      owner,
      keep: input.keep,
    }),
  );
  const unapplied = noEffort ? { effort: asked, source: run.sources.effort! } : undefined;
  const untaken = run.issues.find((issue) => issue.type === 'untaken-effort');
  // Only what was said at this launch is refused: the rest is set aside.
  if (untaken && said.effort) throw new RucherError(untaken.code, untaken.message);
  const effort = unapplied ? parent.effort : untaken ? undefined : run.effort;
  // An effort that was not passed leaves a fork the session's, and another agent none.
  const sources: RunSources = {
    ...run.sources,
    effort: unapplied
      ? parent.effort
        ? "the session's"
        : null
      : untaken
        ? null
        : run.sources.effort,
  };
  const askedMode = input.cold ? 'cold' : input.fork ? 'fork' : undefined;
  const presetSources = preset && {
    mode: presetMode({
      preset,
      kind,
      kindMode: kindDef.mode,
      asked: input.noFork ? input.noFork.asked : askedMode,
      step: step?.mode,
      noFork: input.noFork?.reason,
    }),
    ...sources,
  };
  if (cold && !input.mission?.trim()) {
    throw new RucherError(
      'MISSION_REQUIRED',
      `${input.name} runs cold and does not see the conversation: pass a mission`,
    );
  }
  const job = jobOf(carnet, session, {
    job: input.job,
    name: input.name,
    task: input.task,
    previous: chainStart?.previous,
    origin: input.origin,
    target,
    // The step's job, whatever the launch says.
    ...(chainStart && 'job' in chainStart.chain ? { job: chainStart.chain.job } : {}),
    attachments,
  });
  const outsidePlan = chainJob === undefined && specRefs.length === 0;
  if (resolved.byLead && outsidePlan && definition.access.includes('isolated')) {
    refuseLeadFix(carnet, session, subject, attachments);
  }
  const agent = carnet.agents.startWith(
    session,
    {
      job,
      name: input.name,
      task: input.task,
      kind,
      kindDef,
      target,
      isolatedSpace: resolved.isolatedSpace,
      providerData: resolved.providerData,
      sandbox: input.sandbox === true ? freeSandbox(workspace, input.name) : input.sandbox,
      harness: run.harness,
      model: run.model,
      effort,
      context: cold ? 'cold' : 'fork',
      mission: input.mission,
      brief: refs.length ? { ...givenBrief(input), refs } : givenBrief(input),
      origin: input.origin,
      preset: presetSources ? presetSnapshot(preset, presetSources) : resolved.carried,
      sources: presetSources || sources,
      level: input.level ?? preset?.level,
    },
    attachments,
    chainStart,
  );
  if (spec) keepSpecJob(carnet, agent, spec.job);
  approveSources(carnet, session, agent, stepHost(input));
  if (workspace) {
    for (const folder of [reportsDirectory(workspace), notesDirectory(workspace)]) {
      mkdir(folder, { recursive: true });
    }
  }
  return {
    agent,
    cold,
    run,
    ...(untaken ? { ignoredEffort: run.effort } : {}),
    sources,
    ...(unapplied ? { unappliedEffort: unapplied } : {}),
    step: runStepOf(carnet, agent),
    ...(presetSources ? { preset: { name: preset.name, sources: presetSources } } : {}),
    ...(preset?.warnings.length ? { warnings: preset.warnings } : {}),
    reportPath: workspace ? reportPath(workspace, agent.name, agent.id) : undefined,
    effects: resolved.server ? [{ type: 'launch', agent: agent.id }] : [],
  };
}

function stepHost({
  models,
  efforts,
  forkUnavailable,
}: Pick<CreateAgentInput, 'models' | 'efforts' | 'forkUnavailable'>): StepRunHost {
  return { models, efforts: efforts as StepRunHost['efforts'], forkUnavailable };
}

// Work on a plan approves it; reading it does not.
function approveSources(carnet: Carnet, session: string, agent: Agent, host: StepRunHost): void {
  if (agentAccess(agent) !== 'isolated') return;
  const named = agentTarget(agent.target);
  const target = named ? carnet.agents.get(session, named) : undefined;
  const sources = (agent.attachments ?? []).flatMap((attachment) =>
    attachment.type === 'deliverable' && attachment.section === 'plan'
      ? (carnet.agents.byId(attachment.agent) ?? [])
      : [],
  );
  for (const source of target ? [...sources, target] : sources) approvePlan(carnet, source, host);
}

export type PromoteInput = Omit<
  PromoteAgentInput,
  'kindDef' | 'kinds' | 'isolatedSpace' | 'isolationRequired' | 'brief'
> & {
  why?: string | undefined;
  done?: string | undefined;
  budget?: LaunchBriefInput['budget'];
  // As at launch.
  isolated?: string | false | undefined;
  baseCommit?: string | undefined;
  deliver?: DeliverInput | undefined;
  repo?: string | undefined;
  // The name of the new agent, when the promotion starts one.
  newName?: string | undefined;
  // The efforts a model takes, when the harness lists them.
  efforts?: CreateAgentInput['efforts'];
  models?: CreateAgentInput['models'];
  forkUnavailable?: CreateAgentInput['forkUnavailable'];
  // The definition a plan's step froze, in place of today's.
  frozen?: KindDefinition | undefined;
};

/**
 * Starts an agent of a server session on a definition already chosen, in the space it asks for.
 * `discard` takes that space back when what follows fails.
 */
export function startInSpace(
  carnet: Carnet,
  session: string,
  input: {
    name: string;
    definition: KindDefinition;
    deliver: DeliverInput | undefined;
    // Asked only when a space is made.
    repo: () => string | undefined;
    agent: Omit<StartAgentInput, 'name' | 'kindDef' | 'isolatedSpace' | 'providerData'>;
  },
): { agent: Agent; discard: () => void } {
  const { name, definition, deliver } = input;
  const { job } = input.agent;
  const aim = aimFor(carnet, session, { job: job ?? undefined, definition });
  const provide = () =>
    WORKSPACE_PROVIDER.needed(definition)
      ? WORKSPACE_PROVIDER.provide(carnet, session, {
          name,
          kind: definition.name,
          definition,
          repo: input.repo(),
          deliver,
          aim,
        })
      : undefined;
  return withSpace(aim, provide, (made) => {
    const agent = carnet.agents.start(session, {
      ...input.agent,
      name,
      kindDef: withDeliver(carnet, name, definition, made?.path, deliver, aim?.name),
      isolatedSpace: made?.path,
      providerData: providerData(made?.data, undefined),
    });
    aim?.record(agent.job!);
    return {
      agent,
      discard: () => {
        made?.discard();
        aim?.discard();
      },
    };
  });
}

export interface PromoteResult {
  // The agent that continues: the same one, or a new one.
  agent: ClosedAgent;
  // The agent a new one replaced, closed.
  replaced?: string | undefined;
  from: string;
  // Whether the agent that continues runs cold.
  cold: boolean;
  // The chain the agent held a current step of: gone on to the promoted step, or left.
  run?: { run: StepChain; left: boolean } | undefined;
  // The report of the former kind, copied aside.
  kept?: string | undefined;
  // What became of the effort the promotion asked for.
  effort?: EffortReport | undefined;
  sources: RunSources;
  // The reviewed agent dropped, its isolated space taken over by the promoted reviewer.
  handedOver?: string | undefined;
  effects: AgentEffect[];
}

// Only a server resumes a cold agent's own conversation: elsewhere a new agent takes over.
export function promotionStartsNew(
  carnet: Carnet,
  session: string,
  current: Agent,
  input: PromoteInput,
  kindDef: KindDefinition | undefined,
): boolean {
  const resumable = !!current.harnessRef && runsAgents(carnet, session);
  if (current.context === 'cold' && !resumable) {
    if (input.fork) {
      throw new RucherError(
        'INVALID_KIND',
        `${current.name} ran cold: it has no conversation to continue as a fork`,
      );
    }
    return true;
  }
  if (!kindDef) return false;
  // A resumed cold agent continues unless cold is asked, whatever its new kind's default.
  const fork = input.fork || (current.context === 'cold' && !input.cold);
  return agentMode(kindDef, { cold: input.cold, fork }) === 'cold';
}

export function promote(
  carnet: Carnet,
  session: string,
  name: string,
  given: PromoteInput,
): PromoteResult {
  const current = requireOpenAgent(carnet, session, name);
  requireNotHeld(carnet, session, name, 'its promotion');
  const definition = given.frozen ?? (given.kind ? carnet.kindDefinition(given.kind) : undefined);
  if (definition?.root === SPEC_KIND) {
    throw new RucherError(
      'INVALID_KIND',
      `${SPEC_KIND} is launched with its folder, not promoted to`,
    );
  }
  const server = runsAgents(carnet, session);
  if (server && definition && !given.isolated && !current.isolatedSpace) {
    refuseWithoutRepo(carnet, definition);
  }
  const step = runStepOf(carnet, current);
  const onPath = step?.current === true && step.transition === `promote ${given.kind}`;
  const nextStep = onPath ? step.run.steps[step.index + 1] : undefined;
  const startsNew = promotionStartsNew(
    carnet,
    session,
    current,
    given.cold || given.fork ? given : { ...given, cold: nextStep?.mode === 'cold' },
    definition,
  );
  if (given.newName && !startsNew) {
    throw new RucherError(
      'INVALID_NAME',
      `${name} continues as itself: new_name only names a new agent`,
    );
  }
  if (startsNew)
    carnet.agents.checkPromotion(session, name, {
      kind: given.kind,
      isolatedSpace: given.isolated || undefined,
      target: given.target,
    });
  const newName = startsNew
    ? given.newName?.trim() || carnet.agents.successorName(session, name)
    : name;
  const givesPlan = givesPlanAway(current, definition);
  const asked = carnet.agents.taskBrief(current);
  if (
    startsNew &&
    !given.mission?.trim() &&
    !current.mission &&
    !(asked.goal ?? asked.formerGoal)
  ) {
    throw new RucherError(
      'MISSION_REQUIRED',
      `${newName} starts cold and will not see the conversation: pass a mission`,
    );
  }
  const reviewed = reviewedSpace(carnet, session, current, definition, given);
  if (reviewed) requireSameDestination(carnet, session, current, reviewed.reviewed);
  const space = reviewed?.isolatedSpace ?? (given.isolated || current.isolatedSpace);
  refuseSpaceOutsideCopy(carnet, name, space);
  const input = reviewed
    ? { ...given, isolated: reviewed.isolatedSpace, providerData: reviewed.providerData }
    : given;
  const needsSpace =
    definition && input.isolated === undefined && !current.isolatedSpace
      ? WORKSPACE_PROVIDER.needed(definition)
      : false;
  // A promotion that keeps its kind can still be given another space or base.
  const respaced =
    given.isolated !== undefined || given.baseCommit ? kindDefOf(current) : undefined;
  const aimed = definition ?? respaced;
  const aim =
    aimed &&
    aimFor(carnet, session, {
      job: current.job ?? undefined,
      definition: aimed,
      isolated: given.isolated,
      baseCommit: given.baseCommit,
    });
  if (startsNew && needsSpace && !server) {
    throw new RucherError(
      'ISOLATION_REQUIRED',
      WORKSPACE_PROVIDER.required(carnet, session, {
        name: newName,
        kind: definition!.name,
        base: input.baseCommit,
      }),
    );
  }
  const provide = () =>
    server && needsSpace
      ? WORKSPACE_PROVIDER.provide(carnet, session, {
          name: newName,
          kind: definition!.name,
          definition,
          base: input.baseCommit,
          deliver: input.deliver,
          aim,
          ...fromReviewed(carnet, current, input.repo),
        })
      : undefined;
  return withSpace(aim, provide, (made) => {
    if (givesPlan) carnet.steps.dropPlan(current.id);
    const placed = made
      ? { ...input, isolated: made.path, providerData: made.data, baseCommit: undefined }
      : input;
    const result = startsNew
      ? promoteAsNew(
          carnet,
          session,
          current,
          newName,
          placed,
          definition!,
          step,
          server,
          aim?.name,
        )
      : promoteAgent(carnet, session, current, placed, definition, server, aim?.name);
    if (current.job !== null) aim?.record(current.job);
    if (!reviewed) return result;
    carnet.steps.hand(reviewed.reviewed.id, result.agent.id);
    // One agent carries an isolated space to its apply: the reviewed one hands it over.
    const dropped = carnet.agents.drop(
      session,
      reviewed.reviewed.name,
      `its worktree goes on with ${result.agent.name}`,
    );
    const close = server ? [{ type: 'close' as const, agent: dropped.id }] : [];
    return { ...result, handedOver: dropped.name, effects: [...close, ...result.effects] };
  });
}

// A worktree holds the work of one destination, the main checkout being one.
function requireSameDestination(
  carnet: Carnet,
  session: string,
  current: Agent,
  reviewed: Agent,
): void {
  const of = ({ job }: Agent) =>
    job === null ? undefined : destinationOf(carnet.jobs.require(session, job))?.name;
  if (of(current) === of(reviewed)) return;
  throw new RucherError(
    'INVALID_INPUT',
    `${current.name} cannot take the worktree of ${reviewed.name}, whose job delivers elsewhere: promote in the job of ${reviewed.name}`,
  );
}

// An agent that reviewed the job or a range goes on from what the checkout holds, in the repo it
// read when there is only one.
function fromReviewed(carnet: Carnet, current: Agent, repo: string | undefined) {
  const workspace = carnet.workspace;
  if (!workspace || reviewTargetText(workspace, current.id) === undefined) return { repo };
  const read = reviewTargetRepos(workspace, current.id);
  return { repo: repo ?? (read.length === 1 ? read[0] : undefined), integrated: true };
}

/** Whether a promotion gives the agent's whole plan to one agent that writes code. */
export function givesPlanAway(current: Agent, definition: KindDefinition | undefined): boolean {
  return !!definition?.access.includes('isolated') && deliverablesOf(current).includes('plan');
}

// A reviewer promoted to an isolated kind fixes its findings where the reviewed agent's work is.
export function reviewedSpace(
  carnet: Carnet,
  session: string,
  current: Agent,
  definition: KindDefinition | undefined,
  input: PromoteInput,
): { isolatedSpace: string; providerData: ProviderData | undefined; reviewed: Agent } | undefined {
  if (input.isolated !== undefined || current.isolatedSpace || !current.target) return undefined;
  if (!definition?.access.includes('isolated') || !mayProduce(current, 'findings')) {
    return undefined;
  }
  const named = agentTarget(current.target);
  const reviewed = named ? carnet.agents.get(session, named) : undefined;
  if (!reviewed?.isolatedSpace || reviewed.status === 'closed') return undefined;
  if (reviewed.status === 'running') {
    throw new RucherError(
      'INVALID_KIND',
      `${reviewed.name} still works in the isolated space ${current.name} would take: wait for it to finish`,
    );
  }
  return {
    isolatedSpace: reviewed.isolatedSpace,
    providerData: reviewed.providerData ?? undefined,
    reviewed,
  };
}

// What was kept about the former space, its branch included, does not describe the new one.
function movesSpace(current: Agent, input: PromoteInput): boolean {
  return !!current.isolatedSpace && !!input.isolated && input.isolated !== current.isolatedSpace;
}

function promoteAgent(
  carnet: Carnet,
  session: string,
  current: Agent,
  input: PromoteInput,
  definition: KindDefinition | undefined,
  server: boolean,
  destination: string | undefined,
): PromoteResult {
  const { name } = current;
  // A promotion keeps the isolated space it had: false only spares asking for a new one.
  const isolatedSpace = input.isolated || current.isolatedSpace || undefined;
  const kindDef =
    definition &&
    withDeliver(
      carnet,
      name,
      definition,
      definition.access.includes('isolated') ? isolatedSpace : undefined,
      input.deliver,
      destination,
    );
  const step = runStepOf(carnet, current);
  const onPath = step?.current === true && step.transition === `promote ${input.kind}`;
  const nextStep = onPath ? step.run.steps[step.index + 1] : undefined;
  const asked = nextStep?.run;
  const main = carnet.sessions.require(session);
  const choice = chooseRun({
    kind: input.kind ?? kindWord(current),
    context: 'promote',
    // A cold agent's pair was its own choice at launch: nothing to hold against the step's.
    step: current.context === 'cold' ? { effort: asked?.effort } : asked,
    parent: {
      harness: (current.harness ?? undefined) as Harness | undefined,
      model: current.model ?? undefined,
      effort: (current.effort ?? undefined) as Effort | undefined,
    },
    interface: main.interface,
    config: launchConfig(carnet.env, carnet.workspace, false),
    catalogue: harnessCatalogue(main, {
      models: input.models,
      efforts: server ? input.efforts : undefined,
    }),
  });
  if (asked && input.kind) requireRun(choice);
  const kept = promotedFindings(carnet, session, name);
  let agent: ClosedAgent = carnet.agents.promote(session, name, {
    ...input,
    brief: givenBrief(input),
    isolatedSpace: input.isolated || undefined,
    providerData: providerData(
      input.providerData,
      input.baseCommit ?? (movesSpace(current, input) ? baseCommitOf(current) : undefined),
    ),
    isolationRequired:
      input.isolated === undefined && kindDef
        ? WORKSPACE_PROVIDER.required(carnet, session, {
            name,
            kind: kindDef.name,
            base: input.baseCommit,
          })
        : undefined,
    kindDef,
    untold: server && !!current.harnessRef,
  });
  const effort = stepEffort(choice, asked?.effort, current.model, server);
  const passed = !effort || (!effort.untakenBy && !effort.unapplied);
  if (effort && passed) {
    agent = { ...agent, ...carnet.agents.setEffort(agent.id, effort.effort) };
  }
  // A step's effort that was not passed leaves the agent its own.
  const sources = {
    ...choice.sources,
    effort: passed ? choice.sources.effort : current.effort ? "the agent's" : null,
  };
  if (agentAccess(agent) === 'isolated') approvePlan(carnet, current, stepHost(input));
  if (kept.length)
    carnet.agents.attach(agent.id, [{ type: 'findings', review: agent.id, n: kept }]);
  const run = leaveRun(carnet, step, input.kind, agent);
  let keptReport: string | undefined;
  if (current.reportPath && exists(current.reportPath)) {
    keptReport = keptReportPath(current.reportPath, kindWord(current));
    copyFile(current.reportPath, keptReport);
  }
  return {
    agent,
    from: kindWord(current),
    cold: agent.context === 'cold',
    run,
    kept: keptReport,
    ...(effort ? { effort } : {}),
    sources,
    effects: server ? promoteEffects(carnet, current, agent) : [],
  };
}

// What became of a step's effort on the agent that continues, checked against its own model.
function stepEffort(
  choice: RunChoice,
  effort: Effort | undefined,
  model: string | null,
  server: boolean,
): (EffortReport & { effort: Effort }) | undefined {
  if (!effort) return undefined;
  const said = { effort, source: 'step' };
  if (!server) return { ...said, unapplied: true };
  const untaken = choice.issues.some((issue) => issue.type === 'untaken-effort');
  return untaken ? { ...said, untakenBy: model! } : said;
}

function promotedFindings(carnet: Carnet, session: string, name: string): number[] {
  return carnet.findings
    .list(session, name)
    .filter((finding) => finding.decision === 'promoted')
    .map((finding) => finding.n);
}

// Where the agent's chain goes: to the step it is promoted to, or it ends or is left.
function leaveRun(
  carnet: Carnet,
  step: RunStep | undefined,
  kind: string | undefined,
  agent: Agent,
): PromoteResult['run'] {
  if (!step?.current) return undefined;
  // The steps moved with the agent: on the path, it now does the next one.
  if (step.transition === `promote ${kind}`) {
    const place = carnet.steps.placeOf(agent);
    return place && { run: place.run, left: false };
  }
  // The loop's exhausted step ends the chain when there is no step after it.
  const ends =
    loopSpent(step) &&
    step.loop?.exhausted === `promote ${kind}` &&
    !step.run.steps[step.index + 1];
  return { run: { ...step.run, status: ends ? 'done' : 'left' }, left: !ends };
}

function successorBrief(former: LaunchBrief, input: PromoteInput) {
  return {
    why: input.why?.trim() || former.why,
    done: input.done,
    budget: input.budget ?? former.budget,
  };
}

// run.allowed keeps the former run; when the config cannot be read, that run is said instead.
function keptRun(
  carnet: Carnet,
  current: Agent,
): Pick<CreateAgentInput, 'keep' | 'harness' | 'model'> {
  const run = {
    harness: (current.harness ?? undefined) as Harness | undefined,
    model: current.model ?? undefined,
  };
  if (allowedOfSession(carnet.env, carnet.workspace).length) return { keep: run };
  try {
    launchConfig(carnet.env, carnet.workspace, true);
    return {};
  } catch (error) {
    if (!(error instanceof RucherError) || error.code !== 'CONFIG_INVALID') throw error;
    return run;
  }
}

// The new agent starts from what the old one produced, which closes.
function promoteAsNew(
  carnet: Carnet,
  session: string,
  current: Agent,
  newName: string,
  input: PromoteInput,
  definition: KindDefinition,
  step: RunStep | undefined,
  server: boolean,
  destination: string | undefined,
): PromoteResult {
  const isolatedSpace = input.isolated || current.isolatedSpace || undefined;
  const asked = carnet.agents.taskBrief(current);
  const goal = asked.goal ?? asked.formerGoal;
  // A plan's own mission holds limits its implementer must not take: the plan is its work.
  const mission =
    input.mission?.trim() ||
    (givesPlanAway(current, definition)
      ? planWorkMission(current.name)
      : goal
        ? withMission(goal, current.mission)
        : (current.mission ?? undefined));
  const moved = movesSpace(current, input);
  const keptData = providerData(
    moved ? input.providerData : { ...current.providerData, ...input.providerData },
    input.baseCommit ?? (moved ? baseCommitOf(current) : undefined),
  );
  const handed = handedOn(carnet, current);
  const open = handed.filter((attachment) => attachment.type === 'findings');
  const kept = promotedFindings(carnet, session, current.name);
  const attachments: AttachmentInput[] = handed.filter(
    (attachment) => attachment.type !== 'findings',
  );
  if (!handed.length && current.reportPath && exists(current.reportPath)) {
    attachments.push({ type: 'deliverable', agent: current.id, section: 'report' });
  }
  const created = createAgent(
    carnet,
    session,
    {
      name: newName,
      task: current.task ?? current.name,
      kind: definition.name,
      job: current.job ?? undefined,
      cold: true,
      mission,
      ...keptRun(carnet, current),
      ...successorBrief(asked, input),
      target: input.target,
      isolated: isolatedSpace,
      baseCommit: input.baseCommit,
      deliver: input.deliver,
      efforts: input.efforts,
      models: input.models,
      forkUnavailable: input.forkUnavailable,
      level: input.level ?? keptLevel(current, definition.access, definition.level),
      attachments,
      origin: { kind: kindWord(current), agent: current.name },
    },
    {
      kind: definition.name,
      definition,
      chainStart: undefined,
      isolatedSpace,
      providerData: keptData,
      destination,
      server,
      carried: carnet.agents.preset(current.id),
      refs: asked.refs,
    },
  );
  // A read-only kind goes on in the same sandbox; an isolated kind has its isolated space instead.
  if (current.sandbox && agentAccess(created.agent) === 'read-only') {
    carnet.agents.moveSandbox(current.id, created.agent.id);
  }
  // Findings are attached once the agent exists: a start would take them for a spawn.
  const findings: Attachment[] = kept.length
    ? [{ type: 'findings', review: current.id, n: kept }]
    : open;
  if (findings.length) carnet.agents.attach(created.agent.id, findings);
  // Before the close, which would take the work for abandoned.
  carnet.steps.move(current.id, created.agent.id, definition.name);
  const closed = carnet.agents.close(session, current.name, {
    type: 'promoted',
    note: `${current.kind} to ${definition.name}, as ${newName}`,
    payload: { from: current.kind, to: definition.name, successor: newName },
  });
  const run = leaveRun(carnet, step, definition.name, created.agent);
  return {
    agent: { ...carnet.agents.require(session, newName), sandboxRemoved: false },
    replaced: current.name,
    from: kindWord(current),
    cold: true,
    ...effortOf(created),
    sources: created.sources,
    run,
    effects: server
      ? [
          { type: 'close', agent: closed.id },
          { type: 'launch', agent: created.agent.id },
        ]
      : [],
  };
}

function effortOf({ run, ignoredEffort }: CreateResult): Pick<PromoteResult, 'effort'> {
  if (!run.effort) return {};
  const untakenBy = ignoredEffort ? run.model : undefined;
  return { effort: { effort: run.effort, source: run.sources.effort!, untakenBy } };
}

// A runner is fenced where it started, and a cold one's prompt holds its contract: both restart it.
function promoteEffects(carnet: Carnet, current: Agent, agent: Agent): AgentEffect[] {
  const message = promotionMessage(carnet, agent);
  const compact =
    compactWhen(current, 'review') && kindRoot(agent) === 'implement' ? 'review' : undefined;
  const effect =
    agent.context === 'cold' || agent.isolatedSpace !== current.isolatedSpace
      ? { type: 'restart' as const, agent: agent.id, message }
      : { type: 'wake' as const, agent: agent.id, message };
  return [{ ...effect, ...(compact ? { compact } : {}) }];
}
