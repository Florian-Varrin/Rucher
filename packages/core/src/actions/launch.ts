import { type DeliverInput, RucherError } from '@rucher/protocol';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import type { KindDefinition } from '@rucher/protocol';
import type { AttachmentInput } from '@rucher/carnet';
import {
  type Agent,
  agentMode,
  KIND_REQUIRED,
  mayProduce,
  type PromoteAgentInput,
} from '@rucher/carnet';
import type { Carnet, ClosedAgent } from '../carnet.ts';
import { configLevels } from '../config.ts';
import { type ResolvedRun, resolveRun } from '@rucher/config';
import type { Harness } from '@rucher/config';
import { kindBases } from '@rucher/config';
import { reportPath, reportsDirectory } from '@rucher/system';
import { keptReportPath } from '../report.ts';
import { type WorkflowRun } from '@rucher/carnet';
import { loopSpent, planRunStart, type RunStep, runStepOf } from '../workflow-steps.ts';
import { requireOpenAgent } from './agents.ts';
import { withDeliver } from '../code/deliver.ts';
import { type AgentEffect, runsAgents } from '../agent-runtime.ts';
import { WORKSPACE_PROVIDER } from '../domains.ts';
import type { ProvidedWorkspace } from '../workspace-provider.ts';
import { promotedMessage } from '@rucher/render';

export interface CreateAgentInput {
  name: string;
  task: string;
  // A kind or a workflow.
  kind?: string | undefined;
  from?: string | undefined;
  workflowRun?: number | undefined;
  target?: string | undefined;
  baseCommit?: string | undefined;
  // False: a worktree kind the human allows to run without one.
  worktree?: string | false | undefined;
  sandbox?: string | undefined;
  cold?: boolean | undefined;
  fork?: boolean | undefined;
  model?: string | undefined;
  harness?: Harness | undefined;
  effort?: string | undefined;
  mission?: string | undefined;
  attachments?: readonly AttachmentInput[] | undefined;
  deliver?: DeliverInput | undefined;
  // The workspace repo a worktree the server makes branches from, when there are several.
  repo?: string | undefined;
}

export interface CreateResult {
  agent: Agent;
  cold: boolean;
  run: ResolvedRun;
  step?: RunStep | undefined;
  // Where the report is kept; none outside a workspace.
  reportPath?: string | undefined;
  effects: AgentEffect[];
}

// A workspace the server made for a launch that then failed goes with it.
function withWorkspace<T>(workspace: ProvidedWorkspace | undefined, run: () => T): T {
  try {
    return run();
  } catch (error) {
    workspace?.discard();
    throw error;
  }
}

export function create(carnet: Carnet, session: string, input: CreateAgentInput): CreateResult {
  const runStart = planRunStart(carnet, session, input);
  const step = runStart?.workflow.steps[runStart.index];
  const kind = step?.kind ?? input.kind;
  if (!kind) throw new RucherError('INVALID_KIND', KIND_REQUIRED);
  const definition = carnet.kindDefinition(kind);
  const server = runsAgents(carnet, session);
  let made: ProvidedWorkspace | undefined;
  if (input.worktree === undefined && WORKSPACE_PROVIDER.needed(definition)) {
    const place = { name: input.name, kind, base: input.baseCommit, repo: input.repo };
    if (!server) {
      throw new RucherError(
        'WORKTREE_REQUIRED',
        WORKSPACE_PROVIDER.required(carnet, session, place),
      );
    }
    made = WORKSPACE_PROVIDER.provide(carnet, session, place);
  }
  return withWorkspace(made, () =>
    createAgent(carnet, session, input, {
      kind,
      definition,
      runStart,
      worktree: made?.path ?? (input.worktree || undefined),
      baseCommit: input.baseCommit ?? made?.base,
      server,
    }),
  );
}

function createAgent(
  carnet: Carnet,
  session: string,
  input: CreateAgentInput,
  resolved: {
    kind: string;
    definition: KindDefinition;
    runStart: ReturnType<typeof planRunStart>;
    worktree: string | undefined;
    baseCommit: string | undefined;
    server: boolean;
  },
): CreateResult {
  const workspace = carnet.workspace;
  const { kind, definition, runStart } = resolved;
  const step = runStart?.workflow.steps[runStart.index];
  const kindDef = withDeliver(carnet, input.name, definition, resolved.worktree, input.deliver);
  const target =
    input.target ??
    (kindDef.target === 'required' && runStart?.previous ? runStart.previous.name : undefined);
  const launched = input.cold || input.fork;
  const cold =
    agentMode(kindDef, {
      cold: launched ? input.cold : step?.mode === 'cold',
      fork: launched ? input.fork : step?.mode === 'fork',
    }) === 'cold';
  const given = input.harness !== undefined || input.model !== undefined;
  const bases = kindBases(carnet.kinds(), kind);
  const main = carnet.sessions.require(session);
  const parent = {
    harness: (main.harness ?? undefined) as Harness | undefined,
    model: main.model ?? undefined,
  };
  // A step's fork is a fork of the main: its run may only name the main's own.
  if (!cold && !given && step?.run) {
    resolveRun({
      kind,
      bases,
      context: 'fork',
      override: step.run,
      parent,
      interface: 'claude-code',
    });
  }
  const run = resolveRun({
    kind,
    bases,
    context: cold ? 'cold' : 'fork',
    override: given ? { harness: input.harness, model: input.model } : cold ? step?.run : undefined,
    parent: cold ? undefined : parent,
    interface: 'claude-code',
    config: cold ? configLevels(carnet.env, carnet.workspace) : undefined,
  });
  if (cold && !input.mission?.trim()) {
    throw new RucherError(
      'MISSION_REQUIRED',
      `${input.name} runs cold and does not see the conversation: pass a mission`,
    );
  }
  const agent = carnet.agents.startWith(
    session,
    {
      name: input.name,
      task: input.task,
      kind,
      kindDef,
      target,
      baseCommit: resolved.baseCommit,
      worktree: resolved.worktree,
      sandbox: input.sandbox,
      harness: run.harness,
      model: run.model,
      // A fork runs at its main's effort.
      effort: input.effort ?? (cold ? undefined : (main.effort ?? undefined)),
      context: cold ? 'cold' : 'fork',
      mission: input.mission,
    },
    input.attachments,
    runStart,
  );
  if (workspace) mkdirSync(reportsDirectory(workspace), { recursive: true });
  return {
    agent,
    cold,
    run,
    step: runStepOf(carnet, agent),
    reportPath: workspace ? reportPath(workspace, agent.name, agent.id) : undefined,
    effects: resolved.server ? [{ type: 'launch', agent: agent.id }] : [],
  };
}

export type PromoteInput = Omit<
  PromoteAgentInput,
  'kindDef' | 'kinds' | 'stepIndex' | 'worktree'
> & {
  // False: a worktree kind the human allows to run without one.
  worktree?: string | false | undefined;
  deliver?: DeliverInput | undefined;
  repo?: string | undefined;
};

export interface PromoteResult {
  agent: ClosedAgent;
  from: string;
  cold: boolean;
  // The run the agent held a current step of: moved to the promoted step, or left.
  run?: { run: WorkflowRun; left: boolean } | undefined;
  // The report of the former kind, copied aside.
  kept?: string | undefined;
  // The reviewed agent dropped, its worktree taken over by the promoted reviewer.
  handedOver?: string | undefined;
  effects: AgentEffect[];
}

// A cold agent has no conversation to resume as a fork.
function promotionIsCold(
  current: Agent,
  input: PromoteInput,
  kindDef: KindDefinition | undefined,
): boolean {
  if (current.context === 'cold') {
    if (input.fork) {
      throw new RucherError(
        'INVALID_KIND',
        `${current.name} ran cold: it has no conversation to continue as a fork`,
      );
    }
    return true;
  }
  if (!kindDef) return false;
  return agentMode(kindDef, { cold: input.cold, fork: input.fork }) === 'cold';
}

export function promote(
  carnet: Carnet,
  session: string,
  name: string,
  given: PromoteInput,
): PromoteResult {
  const current = requireOpenAgent(carnet, session, name);
  const definition = given.kind ? carnet.kindDefinition(given.kind) : undefined;
  const server = runsAgents(carnet, session);
  const reviewed = reviewedWorktree(carnet, session, current, definition, given);
  const input = reviewed
    ? { ...given, worktree: reviewed.worktree, baseCommit: reviewed.baseCommit }
    : given;
  const made =
    server &&
    definition &&
    input.worktree === undefined &&
    !current.worktree &&
    WORKSPACE_PROVIDER.needed(definition)
      ? WORKSPACE_PROVIDER.provide(carnet, session, {
          name,
          kind: definition.name,
          base: input.baseCommit,
          repo: input.repo,
        })
      : undefined;
  return withWorkspace(made, () => {
    const result = promoteAgent(
      carnet,
      session,
      current,
      made ? { ...input, worktree: made.path, baseCommit: input.baseCommit ?? made.base } : input,
      definition,
      server,
    );
    if (!reviewed) return result;
    // One agent carries a worktree to its apply: the reviewed one hands it over.
    const dropped = carnet.agents.drop(
      session,
      reviewed.reviewed.name,
      `its worktree goes on with ${name}`,
    );
    const close = server ? [{ type: 'close' as const, agent: dropped.id }] : [];
    return { ...result, handedOver: dropped.name, effects: [...close, ...result.effects] };
  });
}

// A reviewer promoted to a worktree kind fixes its findings where the reviewed agent's work is.
function reviewedWorktree(
  carnet: Carnet,
  session: string,
  current: Agent,
  definition: KindDefinition | undefined,
  input: PromoteInput,
): { worktree: string; baseCommit: string | undefined; reviewed: Agent } | undefined {
  if (input.worktree !== undefined || current.worktree || !current.target) return undefined;
  if (!definition?.access.includes('worktree') || !mayProduce(current, 'findings')) {
    return undefined;
  }
  const reviewed = carnet.agents.get(session, current.target);
  if (!reviewed?.worktree || reviewed.status === 'closed') return undefined;
  if (reviewed.status === 'running') {
    throw new RucherError(
      'INVALID_KIND',
      `${reviewed.name} still works in the worktree ${current.name} would take: wait for it to finish`,
    );
  }
  return {
    worktree: reviewed.worktree,
    baseCommit: input.baseCommit ?? reviewed.baseCommit ?? undefined,
    reviewed,
  };
}

function promoteAgent(
  carnet: Carnet,
  session: string,
  current: Agent,
  input: PromoteInput,
  definition: KindDefinition | undefined,
  server: boolean,
): PromoteResult {
  const { name } = current;
  // A promotion keeps the worktree it had: false only spares asking for a new one.
  const worktree = input.worktree || current.worktree || undefined;
  const kindDef =
    definition &&
    withDeliver(
      carnet,
      name,
      definition,
      definition.access.includes('worktree') ? worktree : undefined,
      input.deliver,
    );
  const step = runStepOf(carnet, current);
  const onPath = step?.current === true && step.transition === `promote ${input.kind}`;
  const nextStep = onPath ? step.run.workflow.steps[step.index + 1] : undefined;
  const cold = promotionIsCold(
    current,
    input.cold || input.fork ? input : { ...input, cold: nextStep?.mode === 'cold' },
    kindDef,
  );
  if (cold && !input.mission?.trim() && !current.mission) {
    throw new RucherError(
      'MISSION_REQUIRED',
      `${name} continues cold and will not see the conversation: pass a mission`,
    );
  }
  if (nextStep?.run && input.kind) {
    resolveRun({
      kind: input.kind,
      bases: kindBases(carnet.kinds(), input.kind),
      context: 'promote',
      override: nextStep.run,
      parent: {
        harness: (current.harness ?? undefined) as Harness | undefined,
        model: current.model ?? undefined,
      },
      interface: carnet.sessions.require(session).interface,
    });
  }
  const stepIndex = onPath ? step.index + 1 : undefined;
  // The loop's exhausted step ends the run when there is no step after it.
  const ends =
    !onPath &&
    step?.current === true &&
    loopSpent(step) &&
    step.loop?.exhausted === `promote ${input.kind}` &&
    !step.run.workflow.steps[step.index + 1];
  const kept = carnet.findings
    .list(session, name)
    .filter((finding) => finding.decision === 'promoted')
    .map((finding) => finding.n);
  const agent = carnet.agents.promote(session, name, {
    ...input,
    worktree: input.worktree || undefined,
    worktreeRequired:
      input.worktree === undefined && kindDef
        ? WORKSPACE_PROVIDER.required(carnet, session, {
            name,
            kind: kindDef.name,
            base: input.baseCommit,
          })
        : undefined,
    kindDef,
    cold,
    stepIndex,
  });
  if (kept.length)
    carnet.agents.attach(agent.id, [{ type: 'findings', review: agent.id, n: kept }]);
  const run = step?.current
    ? stepIndex === undefined
      ? ends
        ? { run: carnet.runs.setStatus(step.run.id, 'done'), left: false }
        : { run: carnet.runs.setStatus(step.run.id, 'left'), left: true }
      : { run: carnet.runs.move(step.run.id, stepIndex, agent.id), left: false }
    : undefined;
  let keptReport: string | undefined;
  if (current.reportPath && existsSync(current.reportPath)) {
    keptReport = keptReportPath(current.reportPath, current.kind);
    copyFileSync(current.reportPath, keptReport);
    if (cold) {
      carnet.agents.attach(
        agent.id,
        carnet.agents.resolveAttachments(session, [{ type: 'doc', path: keptReport }]),
      );
    }
  }
  return {
    agent,
    from: current.kind,
    cold,
    run,
    kept: keptReport,
    effects: server ? promoteEffects(current, agent, cold) : [],
  };
}

// A new worktree moves where the agent runs, so its runner restarts there.
function promoteEffects(current: Agent, agent: Agent, cold: boolean): AgentEffect[] {
  if (cold) {
    return [
      { type: 'close', agent: agent.id },
      { type: 'launch', agent: agent.id },
    ];
  }
  const message = promotedMessage(agent.kind);
  return agent.worktree !== current.worktree
    ? [{ type: 'restart', agent: agent.id, message }]
    : [{ type: 'wake', agent: agent.id, message }];
}
