import {
  type Deliver,
  type DeliverInput,
  DeliverSchema,
  deliverText,
  RucherError,
} from '@rucher/protocol';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import type { KindDefinition } from '@rucher/protocol';
import type { AttachmentInput } from '@rucher/carnet';
import { type Agent, agentMode, KIND_REQUIRED, type PromoteAgentInput } from '@rucher/carnet';
import type { Carnet, ClosedAgent } from '../carnet.ts';
import { loadGlobalConfig, usableWorkspaceConfig } from '@rucher/config';
import { loadProfiles, profileLookup } from '@rucher/config';
import { type ConfigLevels, resolveDeliver, type ResolvedRun, resolveRun } from '@rucher/config';
import type { Harness } from '@rucher/config';
import { kindBases } from '@rucher/config';
import { reportPath, reportsDirectory, rucherPaths } from '@rucher/system';
import { keptReportPath } from '../report.ts';
import { type WorkflowRun } from '@rucher/carnet';
import { planRunStart, type RunStep, runStepOf } from '../workflow-steps.ts';
import { worktreeCommandFor, worktreeRequired } from '../worktree-name.ts';
import { requireOpenAgent } from './agents.ts';
import { mainBranch } from '../git-branches.ts';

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
  mission?: string | undefined;
  attachments?: readonly AttachmentInput[] | undefined;
  deliver?: DeliverInput | undefined;
}

export interface CreateResult {
  agent: Agent;
  cold: boolean;
  run: ResolvedRun;
  step?: RunStep | undefined;
  // Where the report is kept; none outside a workspace.
  reportPath?: string | undefined;
}

function configLevels(carnet: Carnet): Omit<ConfigLevels, 'session'> {
  const paths = rucherPaths(carnet.env);
  return {
    global: loadGlobalConfig(paths.config),
    workspace: usableWorkspaceConfig(carnet.workspace),
    profiles: profileLookup(loadProfiles(paths.config, carnet.workspace)),
  };
}

/** The kind's definition as the agent keeps it: deliver resolved when it works in a worktree, else none. */
function withDeliver(
  carnet: Carnet,
  name: string,
  kindDef: KindDefinition,
  worktree: string | undefined,
  launch: DeliverInput | undefined,
): KindDefinition {
  const { deliver: kindDefault, ...rest } = kindDef;
  if (!worktree) {
    if (launch) {
      throw new RucherError(
        'DELIVER_UNAVAILABLE',
        `${name} works without a worktree: deliver only says how far a worktree goes`,
      );
    }
    return rest;
  }
  const resolve = (config?: Omit<ConfigLevels, 'session'>) =>
    resolveDeliver({
      kind: kindDef.name,
      bases: kindBases(carnet.kinds(), kindDef.name),
      kindDefault,
      launch: launch === undefined ? undefined : DeliverSchema.parse(launch),
      config,
    }).value;
  let value: Deliver;
  try {
    value = resolve(configLevels(carnet));
  } catch (error) {
    // A broken config file never stops a fork from starting: the kind's deliver holds.
    if (!(error instanceof RucherError) || error.code !== 'CONFIG_INVALID') throw error;
    value = resolve();
  }
  if (value.target === 'task') {
    throw new RucherError(
      'DELIVER_UNAVAILABLE',
      `deliver ${deliverText(value)} for ${name}: target task needs the Rucher server's integration worktree; pass deliver with target main or own`,
    );
  }
  const base = value.target === 'own' ? mainBranch(worktree) : undefined;
  return { ...rest, deliver: base ? { ...value, base } : value };
}

export function create(carnet: Carnet, session: string, input: CreateAgentInput): CreateResult {
  const workspace = carnet.workspace;
  const runStart = planRunStart(carnet, session, input);
  const step = runStart?.workflow.steps[runStart.index];
  const kind = step?.kind ?? input.kind;
  if (!kind) throw new RucherError('INVALID_KIND', KIND_REQUIRED);
  const definition = carnet.kindDefinition(kind);
  if (input.worktree === undefined && definition.access[0] === 'worktree') {
    throw new RucherError(
      'WORKTREE_REQUIRED',
      worktreeRequired(kind, worktreeCommandFor(carnet, session, input.name, input.baseCommit)),
    );
  }
  const kindDef = withDeliver(
    carnet,
    input.name,
    definition,
    input.worktree || undefined,
    input.deliver,
  );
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
  // A step's fork is a fork of the main: its run may only name the main's own.
  if (!cold && !given && step?.run) {
    const main = carnet.sessions.require(session);
    resolveRun({
      kind,
      bases,
      context: 'fork',
      override: step.run,
      parent: {
        harness: (main.harness ?? undefined) as Harness | undefined,
        model: main.model ?? undefined,
      },
      interface: 'claude-code',
    });
  }
  const run = resolveRun({
    kind,
    bases,
    context: cold ? 'cold' : 'fork',
    override: given ? { harness: input.harness, model: input.model } : cold ? step?.run : undefined,
    interface: 'claude-code',
    config: cold ? configLevels(carnet) : undefined,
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
      baseCommit: input.baseCommit,
      worktree: input.worktree || undefined,
      sandbox: input.sandbox,
      harness: run.harness,
      model: run.model,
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
  };
}

export type PromoteInput = Omit<
  PromoteAgentInput,
  'kindDef' | 'kinds' | 'stepIndex' | 'worktree'
> & {
  // False: a worktree kind the human allows to run without one.
  worktree?: string | false | undefined;
  deliver?: DeliverInput | undefined;
};

export interface PromoteResult {
  agent: ClosedAgent;
  from: string;
  cold: boolean;
  // The run the agent held a current step of: moved to the promoted step, or left.
  run?: { run: WorkflowRun; left: boolean } | undefined;
  // The report of the former kind, copied aside.
  kept?: string | undefined;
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
  input: PromoteInput,
): PromoteResult {
  const current = requireOpenAgent(carnet, session, name);
  const definition = input.kind ? carnet.kindDefinition(input.kind) : undefined;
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
  const agent = carnet.agents.promote(session, name, {
    ...input,
    worktree: input.worktree || undefined,
    worktreeRequired:
      input.worktree === undefined && kindDef
        ? worktreeRequired(
            kindDef.name,
            worktreeCommandFor(carnet, session, name, input.baseCommit),
          )
        : undefined,
    kindDef,
    cold,
    stepIndex,
  });
  const run = step?.current
    ? stepIndex === undefined
      ? { run: carnet.runs.setStatus(step.run.id, 'left'), left: true }
      : { run: carnet.runs.move(step.run.id, stepIndex, agent.id), left: false }
    : undefined;
  let kept: string | undefined;
  if (current.reportPath && existsSync(current.reportPath)) {
    kept = keptReportPath(current.reportPath, current.kind);
    copyFileSync(current.reportPath, kept);
    if (cold) {
      carnet.agents.attach(
        agent.id,
        carnet.agents.resolveAttachments(session, [{ type: 'doc', path: kept }]),
      );
    }
  }
  return { agent, from: current.kind, cold, run, kept };
}
