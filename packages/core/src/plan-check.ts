import {
  type Agent,
  deliverablesOf,
  type FrozenStep,
  JOB_TARGET,
  keptSteps,
  loopProblems,
  type PlanJobStep,
  sharedRepos,
  type ProviderData,
} from '@rucher/carnet';
import {
  CHAIN_STEP_PREFIX,
  DEFAULT_HARNESS,
  DeliverSchema,
  deliverProblem,
  EFFORTS,
  type JobStepView,
  type KindDefinition,
  type LaunchSources,
  type ModelInfo,
  modelNamed,
  parseThen,
  type Step,
  type StepProblem,
  type Level,
} from '@rucher/protocol';
import { plannedSteps, readsApplied } from '@rucher/carnet';
import { plannedRunTag } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { configLevels, definitions } from './config.ts';
import { harnessIsOff } from '@rucher/config';
import { REVIEW_TARGETS, WORKSPACE_PROVIDER } from './domains.ts';
import { launchPreset, presetMode, presetSnapshot } from './launch-preset.ts';
import {
  type DraftStep,
  draftSteps,
  undrawnSteps,
  type Placed,
  planResult,
  type PlanSteps,
  type ReadPlan,
  readPlanSteps,
  withLines,
} from './plan-steps.ts';
import { chooseStepRun, frozenStepRun, type StepRun, type StepRunHost } from './step-run.ts';
import { loopRounds } from './chain-steps.ts';
import {
  type HarnessCatalogue,
  harnessCatalogue,
  servedHarnessIds,
  usableHarnessIds,
} from './harnesses/served.ts';

interface Checked {
  draft: DraftStep;
  run: StepRun;
  // Undefined when the kind or the preset is at fault.
  definition?: KindDefinition | undefined;
  // Set for a step an amendment leaves as written: it is checked against what was approved.
  frozen?: PlanJobStep | undefined;
}

interface Found {
  problems: Placed[];
  warnings: Placed[];
}

const UNFINISHED = { title: '-', brief: { goal: '-', why: '-', done: '-' } };

const oneOf = (names: readonly string[]) => `one of ${names.join(', ')}`;

// The field to point at for a value of the run: what the step wrote, else where it came from.
function runField(step: Partial<Step>, field: 'harness' | 'model' | 'effort'): string {
  if (step.run?.[field] !== undefined) return `run.${field}`;
  return step.preset === undefined ? 'kind' : 'preset';
}

function runProblems(
  carnet: Carnet,
  { draft, run }: Checked,
  catalogue: (harness: string) => HarnessCatalogue,
  continued: Checked | undefined,
  found: Found,
): void {
  const { fields: step, label } = draft;
  const offered = catalogue(run.harness ?? DEFAULT_HARNESS);
  const unavailable = run.issues.some(({ type }) => type === 'unavailable-harness');
  for (const issue of run.issues) {
    const add = (field: string, message: string, fix: string, list = found.problems) =>
      list.push({ step: label, field, message, fix });
    const { source } = issue;
    const asked = source === 'step' ? '' : ` (from ${source})`;
    switch (issue.type) {
      case 'definition': {
        const field = issue.field === 'preset' ? 'preset' : 'kind';
        const known =
          field === 'preset'
            ? definitions(carnet.env, carnet.workspace).presets().resolved
            : carnet.kinds().resolved;
        add(
          step[field] === undefined ? 'preset' : field,
          issue.message,
          `write ${field}: ${oneOf([...known.keys()])}`,
        );
        break;
      }
      case 'config':
        add('kind', issue.message, 'fix the config');
        break;
      case 'unavailable-harness': {
        const usable = usableHarnessIds().filter(
          (id) =>
            id !== run.harness && !harnessIsOff(configLevels(carnet.env, carnet.workspace), id),
        );
        const harness = usable.join(' or ') || 'another harness';
        if (issue.reason) {
          add(runField(step, 'harness'), issue.message, `write harness: ${harness} in run`);
          break;
        }
        add(
          runField(step, 'harness'),
          `${issue.message.replace(/ for [^:]*: the claude-code interface .*/, '')}: it cannot run here`,
          `write harness: ${harness} in run, with a model of its own`,
        );
        break;
      }
      case 'fixed': {
        const field = issue.field as 'harness' | 'model';
        // Without the run it continues, there is nothing to compare with.
        if ((unavailable && field === 'harness') || (step.continue && !continued)) break;
        add(
          runField(step, field),
          issue.message,
          `remove run.${field}, or ${step.continue ? 'remove continue' : 'write mode: cold'}`,
        );
        break;
      }
      case 'unknown-model':
        // Another harness has its own models.
        if (unavailable) break;
        // A launch passes a model it does not know, and the step cannot name another here.
        if (source === "the session's" || source === "the agent's") {
          add(
            runField(step, 'model'),
            `${issue.message}; it is ${source}, which the step keeps`,
            'nothing to change in the step',
            found.warnings,
          );
          break;
        }
        add(
          runField(step, 'model'),
          `${issue.message}${asked}`,
          `write model: ${oneOf((offered.models ?? []).map(({ id }) => id))}`,
        );
        break;
      case 'allowed':
        add('run', issue.message, 'write run: a harness and model from run.allowed');
        break;
      case 'untaken-effort': {
        if (unavailable) break;
        const model = run.model ?? offered.models?.find((one) => one.default)?.id;
        const takes = model ? (offered.efforts?.(model) ?? []) : [];
        add(
          runField(step, 'effort'),
          `${issue.message}${asked}`,
          takes.length ? `write effort: ${oneOf(takes)}` : 'remove effort',
          // A launch sets the effort aside, so it blocks nothing.
          found.warnings,
        );
        break;
      }
    }
  }
}

function kindProblems(
  carnet: Carnet,
  { draft, run, definition }: Checked,
  continued: Checked | undefined,
  changing: number,
  destination: ProviderData | null | undefined,
): StepProblem[] {
  const { fields: step, label } = draft;
  const problems: StepProblem[] = [];
  const add = (field: string, message: string, fix: string) =>
    problems.push({ step: label, field, message, fix });
  const { kind } = run;

  if (definition?.target === 'required' && step.target === undefined) {
    add('target', `a ${kind} step needs a target`, 'write target: <step id>, job or main:<range>');
  }
  if (definition?.target === 'none' && step.target !== undefined) {
    add('target', `a ${kind} step takes no target`, 'remove target');
  }
  if (definition?.target !== 'none' && step.target?.startsWith('main:')) {
    const problem = REVIEW_TARGETS.rangeProblem(carnet, {
      target: step.target,
      repos: step.repos,
      destination,
    });
    if (problem) add('target', problem, 'write target: main:<from>..<to>, with refs git knows');
  }
  if (step.loop && readsApplied(step as Step) && !step.loop.exhausted) {
    add(
      'loop',
      `a loop sends work back to an agent, and target ${step.target} names none`,
      'remove loop, or add exhausted: promote implement',
    );
  }

  // Only a kind with a fixed `then` says what it is promoted to.
  const promoted = (from: KindDefinition | undefined) =>
    from?.then?.flatMap((then) => {
      const parsed = parseThen(then);
      return parsed?.primitive === 'promote' ? [parsed.kind!] : [];
    });
  const before = continued?.definition;
  if (definition && before) {
    const taken = promoted(before);
    if (taken && !taken.includes(definition.name)) {
      add(
        'continue',
        `the ${before.name} agent of ${step.continue} is not promoted to ${kind}`,
        taken.length ? `remove continue, or write kind: ${oneOf(taken)}` : 'remove continue',
      );
    }
  }

  const exhausted = step.loop?.exhausted && parseThen(step.loop.exhausted)?.kind;
  if (exhausted) {
    const taken = promoted(definition);
    if (!carnet.kinds().resolved.has(exhausted)) {
      add(
        'loop.exhausted',
        `there is no kind ${exhausted}`,
        `write exhausted: promote ${taken?.[0] ?? 'implement'}`,
      );
    } else if (definition && definition.name !== exhausted && taken && !taken.includes(exhausted)) {
      add(
        'loop.exhausted',
        `a ${kind} agent is not promoted to ${exhausted}`,
        taken.length ? `write exhausted: promote ${taken[0]}` : 'remove exhausted',
      );
    }
  }

  if (step.deliver !== undefined) {
    const deliver = DeliverSchema.parse(step.deliver);
    const written = typeof step.deliver !== 'string' && step.deliver.target !== undefined;
    const refused = written ? deliverProblem(deliver) : undefined;
    if (refused) add('deliver', refused, 'write target: task, or another level');
    else if (deliver.target === 'own' && changing > 1) {
      add(
        'deliver.target',
        'target own is not allowed when several steps change the code',
        'write target: task or target: main',
      );
    }
  }
  return problems;
}

// With several repositories, a step that makes a worktree names its own.
function repoProblems(
  carnet: Carnet,
  { draft, definition }: Checked,
  continuedBy: (draft: DraftStep) => Checked | undefined,
): StepProblem[] {
  const repos = carnet.workspace?.repos ?? [];
  const { fields: step, label } = draft;
  const makes = (one: Checked) => !!one.definition && WORKSPACE_PROVIDER.needed(one.definition);
  if (repos.length < 2 || step.repos?.length || !definition) return [];
  if (!WORKSPACE_PROVIDER.needed(definition)) return [];
  // One that carries on in a worktree keeps it, one after a review takes over the reviewed one.
  const reviewed = ({ draft: { fields } }: Checked) =>
    fields.target === undefined
      ? undefined
      : continuedBy({ fields: { continue: fields.target } } as DraftStep);
  const seen = new Set<DraftStep>();
  for (let at = continuedBy(draft); at && !seen.has(at.draft); at = continuedBy(at.draft)) {
    const target = reviewed(at);
    if (makes(at) || (target && makes(target))) return [];
    seen.add(at.draft);
  }
  const names = repos.map(({ name }) => name);
  return [
    {
      step: label,
      field: 'repos',
      message: `a ${definition.name} step works in a worktree and the workspace has ${repos.length} repos`,
      fix: `write repos: [<one of ${names.join(', ')}>]`,
    },
  ];
}

// A repo the job has yet to take must hold what its destination starts from.
function destinationProblems(
  carnet: Carnet,
  { draft }: Checked,
  destination: ProviderData | null | undefined,
): StepProblem[] {
  const repos = carnet.workspace?.repos ?? [];
  const { fields: step, label } = draft;
  if (!destination) return [];
  const named = step.repos ?? (repos.length === 1 ? [repos[0]!.name] : []);
  return repos
    .filter((repo) => named.includes(repo.name))
    .flatMap((repo) => {
      const problem = WORKSPACE_PROVIDER.aimProblem(carnet, repo.path, destination);
      return problem ? [{ step: label, field: 'repos', ...problem }] : [];
    });
}

const ties = (step: Partial<Step>): string[] =>
  [...(step.deps ?? []), step.target, step.continue, step.loop?.back].filter(
    (id) => id !== undefined,
  );

/**
 * A step comes after a verify when it is written below it and waits for a step the verify waits for.
 * It has then to wait for the verify too.
 */
function verifyProblems(steps: readonly Step[], verifies: ReadonlySet<string>): StepProblem[] {
  // `target: job` reads every step written above.
  const waited = new Map(
    steps.map((step, at) => [
      step.id,
      step.target === JOB_TARGET
        ? [...ties(step), ...steps.slice(0, at).map(({ id }) => id)]
        : ties(step),
    ]),
  );
  const before = (id: string): Set<string> => {
    const found = new Set<string>();
    const queue = [id];
    for (const at of queue) {
      for (const tie of waited.get(at) ?? []) {
        if (!found.has(tie)) queue.push(tie);
        found.add(tie);
      }
    }
    return found;
  };
  return steps.flatMap((verify, at) => {
    if (!verifies.has(verify.id)) return [];
    const read = waited.get(verify.id)!;
    const earlier = before(verify.id);
    return steps.slice(at + 1).flatMap(({ id }) => {
      const own = before(id);
      if (earlier.has(id) || own.has(verify.id) || !read.some((one) => own.has(one))) return [];
      const message = `comes after the verify ${verify.id} and does not wait for it`;
      const fix = `add ${verify.id} to its deps, or write it above ${verify.id} for it to check`;
      return [{ step: id, field: 'deps', message, fix }];
    });
  });
}

// The ids of the plan taken in the job by steps that stay beside it, or by an earlier plan there.
function takenIds(carnet: Carnet, agent: Agent): Map<string, string> {
  const taken = new Map<string, string>();
  const { job } = agent;
  if (job === null) return taken;
  if (!carnet.steps.ofPlan(agent.id).length) {
    const since = (id: number) => carnet.plans.versions(id)[0]?.createdAt;
    const own = since(agent.id);
    for (const other of carnet.agents.list(agent.session)) {
      if (other.job !== job || other.id === agent.id || other.status === 'closed') continue;
      if (!deliverablesOf(other).includes('plan') || carnet.steps.ofPlan(other.id).length) continue;
      const latest = carnet.plans.latest(other.id);
      // Approved by the launch of an agent on it: it writes no step.
      if (!latest || latest.frozenAt) continue;
      const first = since(other.id);
      const earlier =
        first !== undefined &&
        (own === undefined || first < own || (first === own && other.id < agent.id));
      if (!earlier) continue;
      const read = readPlanSteps(latest.content);
      for (const { label } of read?.drafts ?? []) taken.set(label, `the plan of ${other.name}`);
    }
  }
  for (const { step, agentId } of carnet.steps.besidePlan(job, agent.id).others) {
    const doer = agentId === null ? undefined : carnet.agents.byId(agentId);
    taken.set(step.id, doer ? `the step of ${doer.name}` : `a ${step.kind} step`);
  }
  return taken;
}

function freeId(id: string, used: ReadonlySet<string>): string {
  let n = 2;
  while (used.has(`${id}-${n}`)) n += 1;
  return `${id}-${n}`;
}

// What each step would run on, and the rounds its loop may take.
function withRuns(
  carnet: Carnet,
  views: JobStepView[],
  checked: ReadonlyMap<string, Checked>,
): JobStepView[] {
  return views.map((view) => {
    const found = checked.get(view.step.id);
    if (!found) return view;
    const { run, definition } = found;
    const context = view.step.continue === undefined ? run.mode : 'promote';
    const { loop } = view.step;
    return {
      ...view,
      ...(loop ? { rounds: found.frozen?.step.loop?.rounds ?? loopRounds(carnet, view.step) } : {}),
      ...(definition ? { abbr: definition.abbr, runTag: plannedRunTag({ ...run, context }) } : {}),
      ...(run.level ? { level: run.level } : {}),
    };
  });
}

// What each step runs on, resolved once, after the step it continues.
function stepRuns(
  carnet: Carnet,
  session: string,
  drafts: readonly DraftStep[],
  host: StepRunHost,
  agent: Agent | undefined,
) {
  const byId = new Map<string, DraftStep>();
  for (const draft of drafts) if (!byId.has(draft.label)) byId.set(draft.label, draft);
  const checked = new Map<DraftStep, Checked | null>();
  const kept = keptSteps(
    agent ? carnet.steps.ofPlan(agent.id) : [],
    drafts.map(({ fields }) => fields as Step),
  );
  const continuedBy = (draft: DraftStep): Checked | undefined => {
    const from = draft.fields.continue;
    const before = from === undefined ? undefined : byId.get(from);
    return before && check(before);
  };
  // What `fields` would run on, as this step.
  const choose = (draft: DraftStep, fields: DraftStep['fields']): StepRun => {
    const continued = continuedBy(draft);
    const step = { ...UNFINISHED, ...fields, id: draft.label };
    const { harness, model, effort } = continued?.run ?? {};
    const taken = continued && { harness, model, effort };
    return chooseStepRun(carnet, session, step, host, taken);
  };
  // Null without a kind or a preset, and while a chain of `continue` turns on itself.
  const check = (draft: DraftStep): Checked | undefined => {
    const known = checked.get(draft);
    if (known !== undefined) return known ?? undefined;
    checked.set(draft, null);
    const { fields } = draft;
    const frozen = kept.get(draft.label);
    if (frozen) {
      const result = { draft, run: frozenStepRun(frozen), definition: frozen.kindDef, frozen };
      checked.set(draft, result);
      return result;
    }
    if (fields.kind === undefined && fields.preset === undefined) return undefined;
    const run = choose(draft, fields);
    let definition: KindDefinition | undefined;
    if (!run.issues.some(({ type }) => type === 'definition')) {
      definition = carnet.kindDefinition(run.kind!);
    }
    const result = { draft, run, definition };
    checked.set(draft, result);
    return result;
  };
  return { byId, checked, check, continuedBy, choose };
}

export type RunField = 'harness' | 'model' | 'effort';

export interface StepChoices {
  field: RunField;
  value: string | null;
  // Null first: the step names nothing.
  choices: {
    value: string | null;
    run: string | undefined;
    model?: ModelInfo | undefined;
    unavailable?: string | undefined;
  }[];
}

/**
 * What a step may write for each field of its run without the check finding fault with it, each
 * null choice with what would then run. Nothing for a step that is not written.
 */
export function runChoices(
  carnet: Carnet,
  session: string,
  content: string,
  id: string,
  host: StepRunHost = {},
): StepChoices[] | undefined {
  const drafts = readPlanSteps(content)?.drafts ?? [];
  const offered = { ...host, models: host.models?.length ? host.models : undefined };
  const { byId, choose } = stepRuns(carnet, session, drafts, offered, undefined);
  const draft = byId.get(id);
  if (!draft) return undefined;
  const { fields } = draft;
  const runnable = fields.kind !== undefined || fields.preset !== undefined;
  const runWith = (field: RunField, value: string | undefined) =>
    choose(draft, { ...fields, run: { ...fields.run, [field]: value } as Step['run'] });
  const harness = choose(draft, fields).harness ?? DEFAULT_HARNESS;
  const models = harnessCatalogue(carnet.sessions.require(session), offered)(harness).models ?? [];
  const candidates: Record<RunField, readonly string[]> = {
    // What the step wrote is listed even when the server does not hold it, to say why.
    harness: [
      ...new Set([...servedHarnessIds(), ...(fields.run?.harness ? [fields.run.harness] : [])]),
    ],
    model: models.map((model) => model.id),
    effort: EFFORTS,
  };
  // The default, unless it names an effort that would be set aside.
  const left = (field: RunField) => {
    const run = runWith(field, undefined);
    const aside = field === 'effort' && run.issues.some(({ type }) => type === 'untaken-effort');
    return aside ? undefined : run[field];
  };
  const taken = (field: RunField, value: string) =>
    runWith(field, value).issues.every(
      (issue) =>
        issue.type !== 'definition' &&
        issue.type !== 'config' &&
        issue.field !== field &&
        // A kept model may be reported on the harness that asks for another.
        !(field === 'model' && issue.type === 'fixed'),
    );
  return (['harness', 'model', 'effort'] as const).map((field) => {
    // A refused harness is listed with why; a model or an effort it does not take is left out.
    const offers = (runnable ? candidates[field] : []).flatMap((value) => {
      const unavailable =
        field === 'harness' ? runWith(field, value).refusalOf?.(value) : undefined;
      return unavailable || taken(field, value) ? [{ value, unavailable }] : [];
    });
    return {
      field,
      value: fields.run?.[field] ?? null,
      choices: [
        { value: null, run: runnable ? left(field) : undefined },
        ...offers.map(({ value, unavailable }) => ({
          value,
          run: value,
          model: field === 'model' ? modelNamed(models, value) : undefined,
          ...(unavailable ? { unavailable } : {}),
        })),
      ],
    };
  });
}

/** The load a step of this text starts with; none while the one it writes cannot be read. */
export function stepLoad(
  carnet: Carnet,
  session: string,
  content: string,
  id: string,
  host: StepRunHost = {},
): Level | undefined {
  const drafts = readPlanSteps(content)?.drafts ?? [];
  const { byId, choose } = stepRuns(carnet, session, drafts, host, undefined);
  const draft = byId.get(id);
  if (!draft) return undefined;
  const written = draft.written as { load?: unknown; level?: unknown } | null;
  // An empty key reads as null: written all the same.
  const wrote = written?.load !== undefined || written?.level !== undefined;
  const unread = wrote && draft.fields.level === undefined;
  return unread ? undefined : (choose(draft, draft.fields).level ?? draft.fields.level);
}

/** The harness a step of this text would run on. */
export function stepHarness(
  carnet: Carnet,
  session: string,
  content: string,
  id: string,
  host: StepRunHost = {},
): string | undefined {
  const drafts = readPlanSteps(content)?.drafts ?? [];
  const { byId, choose } = stepRuns(carnet, session, drafts, host, undefined);
  const draft = byId.get(id);
  return draft && (choose(draft, draft.fields).harness ?? draft.fields.run?.harness);
}

/** A plan's `steps` block, checked whole against the session's kinds, presets and models. */
export function checkPlan(
  carnet: Carnet,
  session: string,
  content: string,
  host: StepRunHost = {},
  agent?: Agent,
  aimed?: ProviderData | null,
): PlanSteps {
  return resolvePlan(carnet, session, content, host, agent, aimed).result;
}

/** The check, with each step's choice when the block can be approved. */
export function resolvePlan(
  carnet: Carnet,
  session: string,
  content: string,
  host: StepRunHost = {},
  agent?: Agent,
  aimed?: ProviderData | null,
): { result: PlanSteps; steps: FrozenStep[] } {
  const destination =
    aimed ??
    (agent?.job == null ? undefined : carnet.jobs.require(agent.session, agent.job).destination);
  const read: ReadPlan | undefined = readPlanSteps(content);
  if (!read) return { result: {}, steps: [] };
  const { drafts } = read;
  const offered = { ...host, models: host.models?.length ? host.models : undefined };
  const found: Found = { problems: [], warnings: [] };

  const { byId, checked, check, continuedBy } = stepRuns(carnet, session, drafts, offered, agent);
  const catalogue = harnessCatalogue(carnet.sessions.require(session), offered);

  const all = drafts.flatMap((draft) => check(draft) ?? []);
  const changing = all.filter(({ definition }) => {
    const produces = definition?.produces;
    return Array.isArray(produces) && produces.includes('changes');
  }).length;
  for (const one of all) {
    const continued = continuedBy(one.draft);
    const own: Found = { problems: [], warnings: [] };
    if (!one.frozen) runProblems(carnet, one, catalogue, continued, own);
    const kinds = kindProblems(carnet, one, continued, changing, destination);
    const { loop, target } = one.draft.fields;
    if (!one.frozen && loop?.exhausted && target && readsApplied({ target } as Step)) {
      own.warnings.push({
        step: one.draft.label,
        field: 'loop',
        message: `no round runs: target ${target} names no agent to send back to, so open findings go straight to ${loop.exhausted}`,
      });
    }
    // Only the other steps can put a kept one at fault.
    own.problems.push(
      ...(one.frozen ? kinds.filter(({ field }) => field === 'deliver.target') : kinds),
    );
    if (!one.frozen) {
      own.problems.push(
        ...repoProblems(carnet, one, continuedBy),
        ...destinationProblems(carnet, one, destination),
      );
    }
    const { index } = one.draft;
    for (const problem of own.problems) found.problems.push({ ...problem, index });
    for (const warning of own.warnings) found.warnings.push({ ...warning, index });
  }
  const specs = carnet.specs.open(session);
  for (const { fields, label, index } of drafts) {
    const refs: unknown = fields.brief?.refs;
    if (!Array.isArray(refs)) continue;
    refs.forEach((ref: unknown, at) => {
      const problem = typeof ref === 'string' && specs.problem(ref);
      if (!problem) return;
      found.problems.push({
        step: label,
        field: `brief.refs.${at}`,
        message: problem.replaceAll('\n', ' '),
        fix: 'write an id or id#start of a title, or the absolute path of a file',
        index,
      });
    });
  }
  const written = [...byId].map(([id, { fields }]) => ({ ...UNFINISHED, ...fields, id }));
  for (const { step, field, message } of loopProblems(written)) {
    const [problem, fix] = message.split(/: (.*)/);
    found.problems.push({ step, field, message: problem!, fix, index: byId.get(step!)!.index });
  }

  const verifies = new Set(
    all.filter((one) => one.definition?.root === 'verify').map((one) => one.draft.label),
  );
  for (const problem of verifyProblems(written as Step[], verifies)) {
    const one = byId.get(problem.step!)!;
    if (!checked.get(one)?.frozen) found.problems.push({ ...problem, index: one.index });
  }

  for (const [id, { index }] of byId) {
    if (!id.startsWith(CHAIN_STEP_PREFIX)) continue;
    const message = `starts with ${CHAIN_STEP_PREFIX}, kept for the steps a launch writes`;
    const fix = 'write another id, here and in the steps that name it';
    found.problems.push({ step: id, index, field: 'id', message, fix });
  }

  if (agent) {
    const taken = takenIds(carnet, agent);
    const used = new Set([...taken.keys(), ...byId.keys()]);
    for (const [id, { index }] of byId) {
      const by = taken.get(id);
      if (by === undefined) continue;
      const fix = `write id: ${freeId(id, used)}, here and in the steps that name it`;
      const message = `is already used in the job by ${by}`;
      found.problems.push({ step: id, index, field: 'id', message, fix });
    }
  }

  if (drafts.length > 0 && !offered.models) {
    found.warnings.push({
      step: null,
      field: 'steps',
      message: 'the model list could not be read: the models of the steps are not checked',
    });
  }

  for (const { first, second, repos } of sharedRepos(written)) {
    found.warnings.push({
      step: second,
      index: byId.get(second)!.index,
      field: 'repos',
      message: `can run at the same time as ${first}, on ${repos.join(', ')}: their changes may collide`,
      fix: `add deps: [${first}] if they must not`,
    });
  }

  // A field already at fault is not reported twice.
  const taken = new Set(read.problems.map(({ index, field }) => `${index} ${field}`));
  const added = found.problems.filter(({ index, field }) => !taken.has(`${index} ${field}`));
  const problems = [...read.problems, ...withLines(added, read)];
  const warnings = withLines(found.warnings, read);
  const result = planResult(read, problems, warnings);
  const byLabel = new Map<string, Checked>();
  for (const one of all) {
    if (!byLabel.has(one.draft.label)) byLabel.set(one.draft.label, one);
  }
  if (result.steps) {
    return {
      result: { ...result, steps: withRuns(carnet, result.steps, byLabel) },
      steps: drafts.map((draft) => freeze(carnet, checked.get(draft)!, offered)),
    };
  }
  if (!result.problems) return { result, steps: [] };
  const draft = draftSteps(read);
  const undrawn = undrawnSteps(read, problems, warnings);
  return {
    result: {
      ...result,
      ...(draft.length > 0 ? { draft: withRuns(carnet, plannedSteps(draft), byLabel) } : {}),
      ...(undrawn.length > 0 ? { undrawn } : {}),
    },
    steps: [],
  };
}

// The step with everything its run depends on written in, and the definitions it comes from.
function freeze(
  carnet: Carnet,
  { draft, run, definition, frozen }: Checked,
  host: StepRunHost,
): FrozenStep {
  if (frozen) return frozen;
  const written = draft.fields as Step;
  const { preset: presetName, ...rest } = written;
  const preset = presetName === undefined ? undefined : launchPreset(carnet, presetName);
  const chosen = {
    ...(run.harness ? { harness: run.harness } : {}),
    ...(run.model ? { model: run.model } : {}),
    // An effort the model does not take is set aside, as at launch.
    ...(run.effort && !run.issues.some(({ type }) => type === 'untaken-effort')
      ? { effort: run.effort }
      : {}),
  };
  const step: Step = {
    ...rest,
    kind: run.kind!,
    run: chosen,
    level: run.level!,
    ...(run.mode ? { mode: run.mode } : {}),
    ...(written.loop ? { loop: { ...written.loop, rounds: loopRounds(carnet, written) } } : {}),
  };
  const snapshot =
    preset &&
    presetSnapshot(preset, {
      ...(run.sources as LaunchSources),
      mode: presetMode({
        preset,
        kind: run.kind!,
        kindMode: definition!.mode,
        step: written.mode,
        noFork: host.forkUnavailable,
      }),
    });
  const left = (['model', 'effort'] as const).filter((key) => chosen[key] === undefined);
  const deliver =
    written.deliver === undefined ? WORKSPACE_PROVIDER.delivery(carnet, definition!) : undefined;
  return {
    step,
    written,
    kindDef: definition!,
    ...(snapshot ? { preset: snapshot } : {}),
    ...(left.length ? { left } : {}),
    ...(deliver ? { deliver } : {}),
  };
}
