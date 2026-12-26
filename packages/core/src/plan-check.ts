import { loopProblems } from '@rucher/carnet';
import {
  DeliverSchema,
  deliverProblem,
  type JobStepView,
  type KindDefinition,
  parseThen,
  type Step,
  type StepProblem,
} from '@rucher/protocol';
import { plannedSteps } from '@rucher/carnet';
import { plannedRunTag } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { definitions } from './config.ts';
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
import { chooseStepRun, type StepRun, type StepRunHost } from './step-run.ts';
import { loopRounds } from './workflow-steps.ts';

interface Checked {
  draft: DraftStep;
  run: StepRun;
  // Undefined when the kind or the preset is at fault.
  definition?: KindDefinition | undefined;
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
  host: StepRunHost,
  continued: Checked | undefined,
  found: Found,
): void {
  const { fields: step, label } = draft;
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
      case 'unavailable-harness':
        add(
          runField(step, 'harness'),
          `${issue.message.replace(/ for [^:]*: the claude-code interface .*/, '')}: it is not available yet, only claude-code runs`,
          'write run: { harness: claude-code }, with a model of its own',
        );
        break;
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
          `write model: ${oneOf(host.models!.map(({ id }) => id))}`,
        );
        break;
      case 'untaken-effort': {
        if (unavailable) break;
        const takes = run.model ? (host.efforts?.(run.model) ?? []) : [];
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

  // Only a kind with a fixed `then` says what it is promoted to.
  const promoted = (from: KindDefinition | undefined) =>
    from?.then?.flatMap((then) => {
      const parsed = parseThen(then);
      return parsed?.primitive === 'promote' ? [parsed.kind!] : [];
    });
  const before = continued?.definition;
  if (definition && before && before.name !== definition.name) {
    const taken = promoted(before);
    if (taken && !taken.includes(definition.name)) {
      add(
        'continue',
        `the ${before.name} agent of ${step.continue} is not promoted to ${kind}`,
        `remove continue, or write kind: ${oneOf([before.name, ...taken])}`,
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
      ...(loop ? { rounds: loopRounds(carnet, view.step) } : {}),
      ...(definition ? { abbr: definition.abbr, runTag: plannedRunTag({ ...run, context }) } : {}),
      ...(run.level ? { level: run.level } : {}),
    };
  });
}

/** A plan's `steps` block, checked whole against the session's kinds, presets and models. */
export function checkPlan(
  carnet: Carnet,
  session: string,
  content: string,
  host: StepRunHost = {},
): PlanSteps {
  const read: ReadPlan | undefined = readPlanSteps(content);
  if (!read) return {};
  const { drafts } = read;
  const offered = { ...host, models: host.models?.length ? host.models : undefined };
  const found: Found = { problems: [], warnings: [] };

  const byId = new Map<string, DraftStep>();
  for (const draft of drafts) if (!byId.has(draft.label)) byId.set(draft.label, draft);
  const checked = new Map<DraftStep, Checked | null>();
  const continuedBy = (draft: DraftStep) => {
    const from = draft.fields.continue;
    const before = from === undefined ? undefined : byId.get(from);
    return before && check(before);
  };
  // Null without a kind or a preset, and while a chain of `continue` turns on itself.
  const check = (draft: DraftStep): Checked | undefined => {
    const known = checked.get(draft);
    if (known !== undefined) return known ?? undefined;
    checked.set(draft, null);
    const { fields } = draft;
    if (fields.kind === undefined && fields.preset === undefined) return undefined;
    const continued = continuedBy(draft);
    const step = { ...UNFINISHED, ...fields, id: draft.label };
    const { harness, model, effort } = continued?.run ?? {};
    const agent = continued && { harness, model, effort };
    const run = chooseStepRun(carnet, session, step, offered, agent);
    let definition: KindDefinition | undefined;
    if (!run.issues.some(({ type }) => type === 'definition')) {
      definition = carnet.kindDefinition(run.kind!);
    }
    const result = { draft, run, definition };
    checked.set(draft, result);
    return result;
  };

  const all = drafts.flatMap((draft) => check(draft) ?? []);
  const changing = all.filter(({ definition }) => {
    const produces = definition?.produces;
    return Array.isArray(produces) && produces.includes('changes');
  }).length;
  for (const one of all) {
    const continued = continuedBy(one.draft);
    const own: Found = { problems: [], warnings: [] };
    runProblems(carnet, one, offered, continued, own);
    own.problems.push(...kindProblems(carnet, one, continued, changing));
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

  if (drafts.length > 0 && !offered.models) {
    found.warnings.push({
      step: null,
      field: 'steps',
      message: 'the model list could not be read: the models of the steps are not checked',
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
  if (result.steps) return { ...result, steps: withRuns(carnet, result.steps, byLabel) };
  if (!result.problems) return result;
  const draft = draftSteps(read);
  const undrawn = undrawnSteps(read, problems, warnings);
  return {
    ...result,
    ...(draft.length > 0 ? { draft: withRuns(carnet, plannedSteps(draft), byLabel) } : {}),
    ...(undrawn.length > 0 ? { undrawn } : {}),
  };
}
