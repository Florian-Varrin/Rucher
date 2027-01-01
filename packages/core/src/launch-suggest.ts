import { exists } from '@rucher/system';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  type AgentMode,
  DEFAULT_HARNESS,
  defaultLevel,
  type Effort,
  type HarnessId,
  type KindCatalog,
  type ModelInfo,
  type RunPair,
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
import {
  allowedRuns,
  chooseRun,
  type ChooseRunInput,
  type Harness,
  harnessRefusal,
  kindBases,
  requireRun,
} from '@rucher/config';
import { jobOwner } from './gestures.ts';
import { joinedJob } from './jobs.ts';
import { coldMissionText, type MissionAttachment, taskLabel } from '@rucher/render';
import type * as z from 'zod/v4';
import type { Carnet } from './carnet.ts';
import type { OpenSpecs } from './specs.ts';
import { configLevels } from './config.ts';
import { harnessCatalogue, modelOffer, servedHarnessIds } from './harnesses/served.ts';
import { configuredLevels } from './levels.ts';
import { DISK_DOCUMENTS, textProblem } from './documents.ts';
import { launchPreset, presetMode, runPreset } from './launch-preset.ts';
import { coldAboveSetting, mainContext } from './kinds.ts';
import {
  chainLabel,
  chainLinks,
  handedOn,
  planChainStart,
  suggestedChains,
} from './chain-steps.ts';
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
  return textProblem(path);
}

function documentLabel(path: string, cwd: string | null): string {
  const rest = cwd ? relative(cwd, path) : '';
  return rest && !rest.startsWith('..') && !isAbsolute(rest) ? rest : path;
}

/** A launch's document: a piece of a spec, else the file it names. */
export function launchDocument(
  specs: OpenSpecs,
  path: string,
): { ref: string; file?: undefined } | { ref?: undefined; file: string } {
  if (specs.holdsEntry(path)) return { ref: path };
  if (exists(resolve(path))) return { file: path };
  if (specs.isRef(path)) return { ref: path };
  return { file: specs.repoFile(path) ?? path };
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
  const specs = carnet.specs.open(session.id);
  return inputs.flatMap((input): MissionAttachment[] => {
    switch (input.type) {
      case 'doc': {
        const { ref, file } = launchDocument(specs, input.path);
        if (ref !== undefined) {
          const problem = specs.problem(ref);
          if (problem) problems.push(problem);
          return problem ? [] : [{ type: 'doc', label: ref }];
        }
        const problem = documentProblem(file);
        if (problem) problems.push(problem);
        return problem ? [] : [{ type: 'doc', label: documentLabel(file, session.cwd) }];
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
  byOwner = false,
): LaunchSuggestion {
  const session = carnet.sessions.require(sessionId);
  const problems: string[] = [];
  const preset = input.preset ? launchPreset(carnet, input.preset) : undefined;
  const planned = preset ? { ...input, kind: input.kind ?? preset.kind } : input;
  const { then, ...plain } = planned;
  const chain = then?.length ? chainLinks(carnet, { ...plain, then }) : undefined;
  if (chain) problems.push(...chain.problems);
  const chainStart = planChainStart(carnet, session.id, chain && !chain.links ? plain : planned);
  const step = chainStart?.links[chainStart.index];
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

  const parent = {
    harness: (session.harness ?? undefined) as Harness | undefined,
    model: session.model ?? undefined,
    effort: (session.effort ?? undefined) as Effort | undefined,
  };
  let owner: 'session' | 'orchestrator' = 'session';
  try {
    owner = jobOwner(
      carnet,
      session.id,
      joinedJob(carnet, session.id, {
        job: input.job,
        name: kind,
        task: input.task ?? kind,
        target: input.target,
        attachments: input.attachments,
      }) ?? null,
    );
  } catch (error) {
    if (!(error instanceof RucherError) || error.code !== 'JOB_NOT_FOUND') throw error;
  }
  let levels: ReturnType<typeof configLevels> | undefined;
  const asked = (said: RunPair): ChooseRunInput => ({
    kind,
    bases: kindBases(carnet.kinds(), kind),
    context: mode,
    said: byOwner ? { effort: said.effort } : said,
    pick: byOwner ? { harness: said.harness, model: said.model } : undefined,
    owner,
    step: step?.run,
    preset: preset && runPreset(preset),
    parent,
    interface: session.interface,
    config: levels,
    home: session.harness ?? undefined,
    catalogue: harnessCatalogue(session, host),
  });
  // Undefined when the config cannot be read.
  const choice = attempt(() => {
    levels = configLevels(carnet.env, carnet.workspace, { strict: mode === 'cold' });
    return chooseRun(asked({ harness: input.harness, model: input.model, effort: input.effort }));
  });
  // The one asked for is listed even when the server does not hold it, to say why.
  const listedIds = new Set([...servedHarnessIds(), ...(input.harness ? [input.harness] : [])]);
  const harnesses = [...listedIds].map((id) => {
    const reason = choice && harnessRefusal(asked({}), id);
    return { id: id as HarnessId, ...(reason ? { unavailable: reason } : {}) };
  });
  // Undefined when the launch would be refused for it.
  const run = choice && attempt(() => requireRun(choice));
  // A refused one still says what was to run.
  const resolved = run ?? choice;
  const harness = (resolved?.harness ??
    input.harness ??
    session.harness ??
    DEFAULT_HARNESS) as HarnessId;
  const model = resolved ? (resolved.model ?? null) : (input.model ?? null);
  const notes: string[] = [];
  let effort = resolved ? (resolved.effort ?? null) : (input.effort ?? null);
  for (const issue of choice?.issues ?? []) {
    if (issue.type === 'untaken-effort') {
      if (issue.source === 'launch') problems.push(issue.message);
      else {
        notes.push(`${issue.message} (${issue.source})`);
        effort = null;
      }
    } else if (issue.type === 'unknown-model' || issue.type === 'unread-models') {
      notes.push(issue.message);
    }
  }
  if (byOwner && levels) {
    const allowed = allowedRuns({ kind, context: mode, config: levels });
    if (allowed.length) {
      notes.push(
        `Pick a run: ${allowed.map((pair) => [pair.harness, pair.model].filter(Boolean).join('/')).join(', ')}`,
      );
    }
  }
  const sources = run && { ...run.sources, effort: effort ? run.sources.effort : null };

  const target =
    input.target?.trim() ||
    (kindDef.target === 'required' && chainStart?.previous ? chainStart.previous.name : undefined);
  const onLoop = !!step?.loop && !!target && target === chainStart?.previous?.name;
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
    chainStart?.previous ? handedOn(carnet, chainStart.previous) : [],
    problems,
  );
  const added = missionAttachments(carnet, session, input.attachments ?? [], problems);
  const chainStep = chainStart && { chain: chainStart.name, index: chainStart.index };
  const mission =
    mode === 'cold'
      ? coldMissionText({
          task: input.task,
          step: chainStep,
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

  const catalogue = harnessCatalogue(session, host)(harness);
  const offered = catalogue.models ?? [];
  const { taken, unheld } = modelOffer(catalogue, input, { model, cold: mode === 'cold' });
  return {
    kind,
    chain: chainStart?.name ?? null,
    stepIndex: chainStart?.index ?? null,
    mode,
    forkUnavailable: host.forkUnavailable,
    harness,
    model,
    effort,
    level: input.level ?? preset?.level ?? defaultLevel(kindDef.access, kindDef.level),
    levels: configuredLevels(carnet.env),
    modelEfforts: [...(taken ?? [])],
    ...(unheld.length ? { unheld } : {}),
    runSource: sources ? (sources.model ?? sources.harness) : 'unresolved',
    effortSource: sources?.effort ?? null,
    ...(sources
      ? {
          sources: {
            ...(preset
              ? {
                  mode: presetMode({
                    preset,
                    kind,
                    kindMode: kindDef.mode,
                    asked: input.mode,
                    step: step?.mode,
                    noFork: host.forkUnavailable,
                  }),
                }
              : {}),
            ...sources,
          },
        }
      : {}),
    notes,
    // A step of a job has its steps already: a chain offered there would be refused.
    thenLabel: then?.length && chain?.links ? chainLabel(kind, then) : null,
    chains: chainStart && !chain?.links ? [] : suggestedChains(carnet, kind),
    repos: needsWorkspace ? (carnet.workspace?.repos ?? []).map((repo) => repo.name) : [],
    mainContext: context ? { tokens: context.tokens, coldAbove } : null,
    suggestCold: !!context && coldAbove !== null && context.tokens > coldAbove,
    mission,
    name: source ? suggestAgentName(source, carnet.kinds(), openNames) : null,
    label: source ? taskLabel(source) : null,
    targets: kindDef.target === 'none' ? [] : targetChoices(carnet, session.id),
    harnesses,
    models: offered.map(({ id, label, default: isDefault, efforts }) => ({
      id,
      ...(label ? { label } : {}),
      ...(isDefault ? { default: true } : {}),
      ...(efforts ? { efforts } : {}),
    })),
    problems,
  };
}
