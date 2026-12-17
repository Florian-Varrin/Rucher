import { RucherError } from '@rucher/protocol';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import type { KindDefinition } from '@rucher/protocol';
import type { AttachmentInput } from '@rucher/carnet';
import { type Agent, agentMode, KIND_REQUIRED, type PromoteAgentInput } from '@rucher/carnet';
import type { Carnet, ClosedAgent } from '../carnet.ts';
import { loadGlobalConfig, usableWorkspaceConfig } from '@rucher/config';
import { loadProfiles, profileLookup } from '@rucher/config';
import { type ResolvedRun, resolveRun } from '@rucher/config';
import type { Harness } from '@rucher/config';
import { kindBases } from '@rucher/config';
import { reportPath, reportsDirectory, rucherPaths } from '@rucher/system';
import { keptReportPath } from '../report.ts';
import { type WorkflowRun } from '@rucher/carnet';
import { planRunStart, type RunStep, runStepOf } from '../workflow-steps.ts';
import { worktreeCommandFor, worktreeRequired } from '../worktree-name.ts';
import { requireOpenAgent } from './agents.ts';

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
}

export interface CreateResult {
  agent: Agent;
  cold: boolean;
  run: ResolvedRun;
  step?: RunStep | undefined;
  // Where the report is kept; none outside a workspace.
  reportPath?: string | undefined;
}

export function create(carnet: Carnet, session: string, input: CreateAgentInput): CreateResult {
  const workspace = carnet.workspace;
  const runStart = planRunStart(carnet, session, input);
  const step = runStart?.workflow.steps[runStart.index];
  const kind = step?.kind ?? input.kind;
  if (!kind) throw new RucherError('INVALID_KIND', KIND_REQUIRED);
  const kindDef = carnet.kindDefinition(kind);
  if (input.worktree === undefined && kindDef.access[0] === 'worktree') {
    throw new RucherError(
      'WORKTREE_REQUIRED',
      worktreeRequired(kind, worktreeCommandFor(carnet, session, input.name, input.baseCommit)),
    );
  }
  const target =
    input.target ??
    (kindDef.target === 'required' && runStart?.previous ? runStart.previous.name : undefined);
  const cold = agentMode(kindDef, { cold: input.cold, fork: input.fork }) === 'cold';
  const given = input.harness !== undefined || input.model !== undefined;
  const run = resolveRun({
    kind,
    bases: kindBases(carnet.kinds(), kind),
    context: cold ? 'cold' : 'fork',
    override: given ? { harness: input.harness, model: input.model } : step?.run,
    interface: 'claude-code',
    config: cold
      ? {
          global: loadGlobalConfig(rucherPaths(carnet.env).config),
          workspace: usableWorkspaceConfig(workspace),
          profiles: profileLookup(loadProfiles(rucherPaths(carnet.env).config, workspace)),
        }
      : undefined,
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
  const kindDef = input.kind ? carnet.kindDefinition(input.kind) : undefined;
  const cold = promotionIsCold(current, input, kindDef);
  if (cold && !input.mission?.trim() && !current.mission) {
    throw new RucherError(
      'MISSION_REQUIRED',
      `${name} continues cold and will not see the conversation: pass a mission`,
    );
  }
  const step = runStepOf(carnet, current);
  const onPath = step?.current === true && step.transition === `promote ${input.kind}`;
  const nextStep = onPath ? step.run.workflow.steps[step.index + 1] : undefined;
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
