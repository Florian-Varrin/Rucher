import { extname, isAbsolute, relative } from 'node:path';
import {
  type AgentMode,
  DEFAULT_HARNESS,
  type Effort,
  type HarnessId,
  type KindCatalog,
  type ModelInfo,
  modelNamed,
  type LaunchSuggestParamsSchema,
  type LaunchSuggestResultSchema,
  RucherError,
} from '@rucher/protocol';
import {
  type Attachment,
  type AttachmentInput,
  agentAccess,
  agentMode,
  KIND_REQUIRED,
  kindWordIn,
} from '@rucher/carnet';
import { type Harness, kindBases, type ResolvedRun, resolveRun, sourceLabel } from '@rucher/config';
import {
  coldMissionText,
  type MissionAttachment,
  taskLabel,
  untakenEffortText,
} from '@rucher/render';
import type * as z from 'zod/v4';
import type { Carnet } from './carnet.ts';
import { configLevels } from './config.ts';
import { DISK_DOCUMENTS } from './documents.ts';
import { launchPreset, presetMode, presetRun } from './launch-preset.ts';
import { coldAboveSetting, mainContext } from './kinds.ts';
import {
  chainLabel,
  chainWorkflow,
  handedOn,
  planRunStart,
  suggestedChains,
} from './workflow-steps.ts';
import { runsAgents } from './agent-runtime.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';

export type LaunchSuggestInput = Omit<z.infer<typeof LaunchSuggestParamsSchema>, 'session'>;
export type LaunchSuggestion = z.infer<typeof LaunchSuggestResultSchema>;

// What only the interface running the session knows.
export interface LaunchHost {
  // Why this session's main cannot be forked now; null when it can.
  forkUnavailable: string | null;
  // The main's context size, when the harness tells it; else read from its transcript.
  mainTokens?: number | undefined;
  efforts?: ((model: string) => readonly Effort[]) | undefined;
  // The models the harness offers.
  models?: readonly ModelInfo[] | undefined;
}

const NAME_WORDS = 3;
const STOPWORDS = new Set(
  `a about after all also an and any are as at be been but by can could do does for from had has
  have how i if in into is it its just make me more my new no not of on one only or our out so
  than that the their them then there these they this to up us use was we what when where which
  who why will with would you your au aux avec ce ces dans de des du elle en est et il ils je la
  le les leur lui ma mais me mes mon ne nos notre nous on ou par pas pour qu que qui sa se ses
  son sur ta te tes ton tu un une vos votre vous`.split(/\s+/),
);

/** Key words of a task, free among the open agents; null when it holds none. */
export function suggestAgentName(
  task: string,
  kinds: KindCatalog,
  taken: ReadonlySet<string>,
): string | null {
  const base = task
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !STOPWORDS.has(word) && !kindWordIn(word, kinds))
    .slice(0, NAME_WORDS)
    .join('-');
  if (!base || kindWordIn(base, kinds)) return null;
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

function targetChoices(carnet: Carnet, session: string): string[] {
  return [
    'main',
    ...carnet.agents
      .list(session)
      .filter((agent) => agentAccess(agent) === 'isolated' && agent.status !== 'running')
      .map((agent) => agent.name),
  ];
}

function documentProblem(path: string): string | undefined {
  if (!isAbsolute(path)) return `A document is given by absolute path, not ${path}`;
  if (DISK_DOCUMENTS.size(path) === undefined) return `No file ${path}`;
  if (extname(path).toLowerCase() !== '.md') return `A reference is a markdown file, not ${path}`;
  return undefined;
}

function documentLabel(path: string, cwd: string | null): string {
  const rest = cwd ? relative(cwd, path) : '';
  return rest && !rest.startsWith('..') && !isAbsolute(rest) ? rest : path;
}

// Each attachment named for the mission, or why agent.create would refuse it; a read never stores
// the documents it is given.
export function missionAttachments(
  carnet: Carnet,
  session: { id: string; cwd: string | null },
  inputs: readonly (AttachmentInput | Attachment)[],
  problems: string[],
): MissionAttachment[] {
  const agentName = (agent: number | string): string | undefined => {
    const found =
      typeof agent === 'number' ? carnet.agents.byId(agent) : carnet.agents.get(session.id, agent);
    if (found?.session === session.id) return found.name;
    problems.push(`No agent ${String(agent)} in this session`);
    return undefined;
  };
  return inputs.flatMap((input): MissionAttachment[] => {
    switch (input.type) {
      case 'doc': {
        const problem = documentProblem(input.path);
        if (problem) problems.push(problem);
        return problem ? [] : [{ type: 'doc', label: documentLabel(input.path, session.cwd) }];
      }
      case 'ref': {
        const reference = carnet.references.get(session.id, input.id);
        if (!reference || reference.removedAt) {
          problems.push(`No reference ${input.id} in this session`);
          return [];
        }
        return [{ type: 'doc', label: documentLabel(reference.path, session.cwd) }];
      }
      case 'deliverable':
      case 'for_main': {
        const agent = agentName(input.agent);
        return agent ? [{ ...input, agent }] : [];
      }
      case 'findings': {
        const review = agentName(input.review);
        return review ? [{ ...input, review }] : [];
      }
    }
  });
}

/** The launch proposal's defaults, resolved as agent.create would, without starting anything. */
export function suggestLaunch(
  carnet: Carnet,
  sessionId: string,
  input: LaunchSuggestInput,
  host: LaunchHost,
): LaunchSuggestion {
  const session = carnet.sessions.require(sessionId);
  const problems: string[] = [];
  const preset = input.preset ? launchPreset(carnet, input.preset) : undefined;
  const planned = preset ? { ...input, kind: input.kind ?? preset.kind } : input;
  const { then, ...plain } = planned;
  const chain = then?.length ? chainWorkflow(carnet, { ...plain, then }) : undefined;
  if (chain) problems.push(...chain.problems);
  const runStart = planRunStart(carnet, session.id, chain && !chain.workflow ? plain : planned);
  const step = runStart?.workflow.steps[runStart.index];
  const kind = step?.kind ?? planned.kind;
  if (!kind) throw new RucherError('INVALID_KIND', KIND_REQUIRED);
  const kindDef = carnet.kindDefinition(kind);
  const attempt = <T>(run: () => T): T | undefined => {
    try {
      return run();
    } catch (error) {
      if (!(error instanceof RucherError)) throw error;
      problems.push(error.message);
      return undefined;
    }
  };

  const chosen = input.mode ?? step?.mode ?? preset?.mode;
  let mode: AgentMode = chosen ?? kindDef.mode;
  if (mode === 'fork' && host.forkUnavailable) {
    if (input.mode === 'fork') problems.push(`No fork: ${host.forkUnavailable}`);
    else mode = 'cold';
  }
  attempt(() => agentMode(kindDef, { cold: mode === 'cold', fork: mode === 'fork' }));
  if (mode === 'cold' && input.mission !== undefined && !input.mission.trim()) {
    problems.push('A cold agent does not see the conversation: it needs a mission');
  }

  const given = input.harness !== undefined || input.model !== undefined;
  const parent = {
    harness: (session.harness ?? undefined) as Harness | undefined,
    model: session.model ?? undefined,
    effort: (session.effort ?? undefined) as Effort | undefined,
  };
  const fromPreset =
    preset &&
    attempt(() =>
      presetRun({
        carnet,
        preset,
        kind,
        mode,
        said: { harness: input.harness, model: input.model, effort: input.effort },
        step: step?.run,
        parent,
        models: host.models,
      }),
    );
  const resolveOwn = () =>
    resolveRun({
      kind,
      bases: kindBases(carnet.kinds(), kind),
      context: mode,
      override: given ? { harness: input.harness, model: input.model } : step?.run,
      effort: input.effort,
      stepEffort: step?.run?.effort,
      parent,
      interface: 'claude-code',
      config: mode === 'cold' ? configLevels(carnet.env, carnet.workspace) : undefined,
    });
  const run: ResolvedRun | undefined = preset ? fromPreset?.run : attempt(resolveOwn);
  const harness = (run?.harness ??
    input.harness ??
    session.harness ??
    DEFAULT_HARNESS) as HarnessId;
  const model = run ? (run.model ?? null) : (input.model ?? null);
  const placed = fromPreset?.sources;
  const fromDefinition = [placed?.model, placed?.harness].find((from) =>
    from?.startsWith('preset'),
  );
  const runSource = !run
    ? 'unresolved'
    : fromDefinition
      ? fromDefinition
      : run.source === 'parent'
        ? "the session's"
        : `${run.key} (${sourceLabel(run.source)})`;
  const notes: string[] = [];
  let effort = run ? (run.effort ?? null) : (input.effort ?? null);
  const takes = model ? host.efforts?.(model) : undefined;
  if (effort && takes && !takes.includes(effort)) {
    const text = untakenEffortText(model!, effort, takes);
    if (input.effort) problems.push(text);
    else {
      notes.push(`${text} (${run!.effortSource})`);
      effort = null;
    }
  }
  if (model && host.models) {
    if (!host.models.length) {
      notes.push(`The model list could not be read: ${model} and its effort are not checked`);
    } else if (!modelNamed(host.models, model)) {
      notes.push(`${model} is not in the account's model list`);
    }
  }

  const target =
    input.target?.trim() ||
    (kindDef.target === 'required' && runStart?.previous ? runStart.previous.name : undefined);
  const onLoop =
    !!runStart?.workflow.steps[runStart.index]?.loop &&
    !!target &&
    target === runStart.previous?.name;
  const targetIssue = carnet.agents.targetProblem(session.id, kind, kindDef, target, onLoop);
  if (targetIssue) problems.push(targetIssue);

  const needsWorkspace = WORKSPACE_PROVIDER.needed(kindDef);
  if (needsWorkspace && runsAgents(carnet, session.id)) {
    attempt(() =>
      WORKSPACE_PROVIDER.check(carnet, session.id, { name: kind, kind, repo: input.repo }),
    );
  }

  const context =
    host.mainTokens !== undefined
      ? { tokens: host.mainTokens, coldAbove: coldAboveSetting(carnet) }
      : mainContext(carnet, session.id);
  const coldAbove = context?.coldAbove ?? null;

  const handed = missionAttachments(
    carnet,
    session,
    runStart?.previous ? handedOn(carnet, runStart.previous) : [],
    problems,
  );
  const added = missionAttachments(carnet, session, input.attachments ?? [], problems);
  const workflowStep = runStart && { workflow: runStart.workflow.name, index: runStart.index };
  const mission =
    mode === 'cold'
      ? coldMissionText({
          task: input.task,
          step: workflowStep,
          attachments: [...handed, ...added],
        })
      : null;
  const source = input.task?.trim() || input.mission?.trim() || undefined;
  const openNames = new Set([
    ...carnet.agents.list(session.id).map((agent) => agent.name),
    ...carnet.launchProposals
      .open(session.id)
      .flatMap((proposal) => (proposal.fields?.name ? [proposal.fields.name] : [])),
  ]);

  const modelEfforts = model ? modelNamed(host.models ?? [], model)?.efforts : undefined;

  return {
    kind,
    workflow: runStart?.workflow.name ?? null,
    stepIndex: runStart?.index ?? null,
    mode,
    forkUnavailable: host.forkUnavailable,
    harness,
    model,
    effort,
    ...(modelEfforts ? { modelEfforts: [...modelEfforts] } : {}),
    runSource,
    effortSource: effort ? (run?.effortSource ?? null) : null,
    ...(preset && fromPreset
      ? {
          sources: {
            ...fromPreset.sources,
            effort: effort ? fromPreset.sources.effort : null,
            mode: presetMode({
              preset,
              kind,
              kindMode: kindDef.mode,
              asked: input.mode,
              step: step?.mode,
              noFork: host.forkUnavailable,
            }),
          },
        }
      : {}),
    notes,
    // A workflow or a run has its steps already: a chain offered there would be refused.
    thenLabel: then?.length && chain?.workflow ? chainLabel(kind, then) : null,
    chains: runStart && !chain?.workflow ? [] : suggestedChains(carnet, kind),
    repos: needsWorkspace ? (carnet.workspace?.repos ?? []).map((repo) => repo.name) : [],
    mainContext: context ? { tokens: context.tokens, coldAbove } : null,
    suggestCold: !!context && coldAbove !== null && context.tokens > coldAbove,
    mission,
    name: source ? suggestAgentName(source, carnet.kinds(), openNames) : null,
    label: source ? taskLabel(source) : null,
    targets: kindDef.target === 'none' ? [] : targetChoices(carnet, session.id),
    models: (host.models ?? []).map(({ id, label, default: isDefault, efforts }) => ({
      id,
      ...(label ? { label } : {}),
      ...(isDefault ? { default: true } : {}),
      ...(efforts ? { efforts } : {}),
    })),
    problems,
  };
}
