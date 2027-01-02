import { plannedSteps } from '@rucher/carnet';
import {
  type MethodResult,
  readableStepFields,
  LOAD_TWICE,
  readSteps,
  type Step,
  STEP_ID,
  type StepProblem,
  StepSchema,
  type UndrawnStep,
} from '@rucher/protocol';
import { type Document, isMap, isScalar, isSeq } from 'yaml';
import { usableHarnessIds } from './harnesses/served.ts';
import { type StepsBlock, stepsBlocks } from './plan-blocks.ts';

export type PlanSteps = Pick<
  MethodResult<'plan.show'>,
  'steps' | 'problems' | 'warnings' | 'draft' | 'undrawn'
>;

export type StepPath = readonly (string | number)[];

/** The line of a path of the block in the plan's text, else of the nearest node holding it. */
export type LineOf = (path: StepPath) => number;

// A problem of the step at `index`: two steps may bear one id.
export type Placed = StepProblem & { index?: number | undefined };

export interface DraftStep {
  // Its place in the list.
  index: number;
  // Its id, or `#<n>` without a readable one.
  label: string;
  // What could be read of it, whole or not.
  fields: Partial<Step>;
  written: unknown;
}

export interface ReadPlan {
  drafts: DraftStep[];
  problems: Placed[];
  warnings: StepProblem[];
  lineOf: LineOf;
}

function offsetOf(document: Document, path: StepPath): number {
  let node: unknown = document.contents;
  let offset = document.contents?.range?.[0] ?? 0;
  for (const segment of path) {
    let next: unknown;
    let at: number | undefined;
    if (isMap(node)) {
      const pair = node.items.find(
        ({ key }) => isScalar(key) && String(key.value) === String(segment),
      );
      if (pair && isScalar(pair.key)) {
        next = pair.value;
        at = pair.key.range?.[0];
      }
    } else if (isSeq(node)) {
      next = node.items[Number(segment)];
      at = (next as { range?: [number] } | undefined)?.range?.[0];
    }
    if (at === undefined) break;
    node = next;
    offset = at;
  }
  return offset;
}

const STEP_FIELDS =
  'id, title, kind, preset, run, mode, load, repos, deps, target, continue, loop, deliver, brief';
const FIELDS_OF: Record<string, string> = {
  '': STEP_FIELDS,
  brief: 'goal, why, done, budget, refs',
  'brief.budget': 'tokens, timeout',
  run: 'harness, model, effort',
  loop: 'back, rounds, exhausted',
  deliver: 'level, target',
};

// What each field takes, by its name without list places.
const FORMS: Record<string, string> = {
  step: 'a map with id, title, kind or preset, and brief',
  id: 'id: <letters, digits, dashes and underscores>',
  title: 'title: <a few words>',
  kind: 'kind: <a kind name>',
  preset: 'preset: <a preset name>',
  run: 'run: { harness: <harness>, model: <model>, effort: <effort> }',
  'run.harness': 'harness: <harness>',
  'run.model': 'model: <a model name>',
  'run.effort': 'effort: low, medium, high, xhigh or max',
  mode: 'mode: fork or mode: cold',
  load: 'load: light, medium, heavy or very heavy',
  level: 'load: light, medium, heavy or very heavy',
  repos: 'repos: [<repo>], each once',
  deps: 'deps: [<step id>], each once',
  target: 'target: <step id>, job or main:<range>',
  continue: 'continue: <step id>',
  loop: 'loop: { back: <step id>, rounds: <number> }',
  'loop.back': 'back: <step id>',
  'loop.rounds': 'rounds: <a number from 1>',
  'loop.exhausted': 'exhausted: promote implement',
  deliver: 'deliver: isolated, apply, commit or pr',
  brief: 'brief: { goal: <what>, why: <why>, done: <how one sees it is finished> }',
  'brief.goal': 'goal: <what there is to get>',
  'brief.why': 'why: <the reason and the constraints>',
  'brief.done': 'done: <how one sees it is finished>',
  'brief.budget': 'budget: { tokens: 600k, timeout: 2h }',
  'brief.budget.tokens': 'tokens: 600k',
  'brief.budget.timeout': 'timeout: 2h',
  'brief.refs': 'refs: [<reference>]',
};

function shapeFix(field: string, message: string): string | undefined {
  const names = field.split('.').filter((part) => !/^\d+$/.test(part));
  if (message === 'is not a field') {
    const parent = names.slice(0, -1).join('.');
    const taken = FIELDS_OF[parent];
    return taken && `remove it: ${parent || 'a step'} takes ${taken}`;
  }
  if (message === 'give either kind or preset') {
    return 'keep one of kind: <name> and preset: <name>';
  }
  if (field === 'mode' && message.startsWith('a continued step')) return 'remove mode';
  if (message === LOAD_TWICE) return 'remove level';
  if (message.startsWith('a step cannot')) return 'write the id of another step, or remove it';
  const usable = usableHarnessIds();
  const harness = usable.length > 1 ? `<${usable.join(' or ')}>` : (usable[0] ?? '<harness>');
  const form = FORMS[names.join('.')]?.replace('<harness>', harness);
  return form && `write ${form}`;
}

const placeholder = { title: '-', brief: { goal: '-', why: '-', done: '-' } };

// Everything wrong with one step, the rules between its own fields included.
function shapeProblems(value: unknown, draft: DraftStep): StepProblem[] {
  const own = readSteps([value]).problems.map(({ field, message }) => ({ field, message }));
  if (own.length === 0) return [];
  const named = () => own.map((problem) => ({ step: draft.label, ...problem }));
  if (typeof value !== 'object' || value === null) return named();
  // The rules between fields only run on a step whose fields are all right.
  const written = (value ?? {}) as Record<string, unknown>;
  const kindWritten = written['kind'] !== undefined || written['preset'] !== undefined;
  const unreadKind = draft.fields.kind === undefined && draft.fields.preset === undefined;
  const whole = StepSchema.safeParse({ ...placeholder, id: 'step-draft', ...draft.fields });
  // What was read holds one key of the two.
  const { load, level } = written;
  if (load !== undefined && level !== undefined && !own.some(({ field }) => field === 'level')) {
    own.push({ field: 'level', message: LOAD_TWICE });
  }
  for (const issue of whole.error?.issues ?? []) {
    const field = issue.path.join('.') || 'step';
    if (kindWritten && unreadKind && field === 'kind') continue;
    if (!own.some((problem) => problem.field === field)) {
      own.push({ field, message: issue.message });
    }
  }
  return named();
}

interface Link {
  to: string;
  field: string;
}

// The steps it names, each with where.
function links({ fields, written }: DraftStep): Link[] {
  const { deps, target, loop } = fields;
  // Its place as written: what could not be read is left out of `fields`.
  const places = (written as { deps?: unknown[] } | null)?.deps ?? [];
  return [
    ...(deps ?? []).map((to) => ({ to, field: `deps.${places.indexOf(to)}` })),
    ...(target && target !== 'job' && !target.startsWith('main:')
      ? [{ to: target, field: 'target' }]
      : []),
    ...(fields.continue ? [{ to: fields.continue, field: 'continue' }] : []),
    ...(loop?.back ? [{ to: loop.back, field: 'loop.back' }] : []),
  ];
}

function cycleThrough(
  start: string,
  next: ReadonlyMap<string, readonly Link[]>,
): { path: string[]; link: Link } | undefined {
  const seen = new Set<string>();
  const queue = (next.get(start) ?? []).map((link) => ({ path: [start, link.to], link }));
  for (const { path, link } of queue) {
    const at = path.at(-1)!;
    if (at === start) return { path, link };
    if (seen.has(at)) continue;
    seen.add(at);
    queue.push(...(next.get(at) ?? []).map(({ to }) => ({ path: [...path, to], link })));
  }
  return undefined;
}

function linkProblems(drafts: readonly DraftStep[]): Placed[] {
  const problems: Placed[] = [];
  const known = new Map<string, DraftStep>();
  for (const draft of drafts) {
    if (!known.has(draft.label)) known.set(draft.label, draft);
  }
  const ids = [...known.keys()].filter((id) => STEP_ID.test(id));
  const next = new Map<string, Link[]>();
  for (const draft of drafts) {
    const found: Link[] = [];
    for (const link of links(draft)) {
      if (link.to === draft.label) continue;
      if (known.has(link.to)) found.push(link);
      else {
        const others = ids.filter((id) => id !== draft.label).join(', ');
        problems.push({
          step: draft.label,
          index: draft.index,
          field: link.field,
          message: `there is no step ${link.to}`,
          fix: others ? `write one of ${others}, or remove it` : 'remove it',
        });
      }
    }
    if (known.get(draft.label) === draft) next.set(draft.label, found);
  }
  // From the last step, where a link back is most likely the mistake. One report per cycle.
  const reported = new Set<string>();
  for (const id of [...known.keys()].reverse()) {
    if (reported.has(id)) continue;
    const cycle = cycleThrough(id, next);
    if (!cycle) continue;
    for (const member of cycle.path) reported.add(member);
    problems.push({
      step: id,
      index: known.get(id)!.index,
      field: cycle.link.field,
      message: `these steps wait for each other: ${cycle.path.join(' → ')}`,
      fix: `remove ${cycle.link.to} from ${cycle.link.field.split('.')[0]}`,
    });
  }
  return problems;
}

export function withLines(problems: readonly Placed[], read: ReadPlan): Placed[] {
  return problems.map((problem) => {
    if (problem.line !== undefined) return problem;
    const { index } = problem;
    const field = problem.field === 'step' ? [] : problem.field.split('.');
    const path = index === undefined ? ['steps'] : ['steps', index, ...field];
    return { ...problem, line: read.lineOf(path) };
  });
}

const refused = (message: string, fix: string, line: number): StepProblem => ({
  step: null,
  field: 'steps',
  message,
  fix,
  line,
});

interface Chosen {
  // The block read as the plan's steps; none when every `steps` block is somebody else's.
  block?: StepsBlock | undefined;
  problems: StepProblem[];
  warnings: StepProblem[];
}

function choose(blocks: readonly StepsBlock[]): Chosen {
  const block =
    blocks.find(({ kind }) => kind === 'rucher') ?? blocks.find(({ kind }) => kind === 'suspect');
  const problems: StepProblem[] = [];
  const warnings: StepProblem[] = [];
  for (const other of blocks) {
    if (!other.closed && other.kind !== 'example') {
      problems.push(
        refused(
          'the steps block has no closing fence',
          'close it with ``` on a line of its own',
          other.line,
        ),
      );
    } else if (other === block) continue;
    else if (other.kind === 'rucher') {
      problems.push(
        refused(
          'a second steps block: only one is read',
          'write all the steps in the first block',
          other.line,
        ),
      );
    } else {
      warnings.push({
        step: null,
        field: 'steps',
        message: "read as an example, not as the plan's steps",
        fix: 'if these are the steps, give each a title, a kind and a brief',
        line: other.line,
      });
    }
  }
  return { block, problems, warnings };
}

/** The block read as the plan's steps. */
export const planBlock = (content: string): StepsBlock | undefined =>
  choose(stepsBlocks(content)).block;

/** The `steps` block of a plan; nothing for a plan without one. */
export function readPlanSteps(content: string): ReadPlan | undefined {
  const blocks = stepsBlocks(content);
  if (blocks.length === 0) return undefined;
  const { block, problems: around, warnings } = choose(blocks);
  const lineAt = (offset: number) =>
    block ? block.line + block.lines.linePos(offset).line : blocks[0]!.line;
  const lineOf: LineOf = (path) => lineAt(block ? offsetOf(block.document, path) : 0);
  const unread = (problems: StepProblem[]): ReadPlan => ({
    drafts: [],
    problems: [...around, ...problems],
    warnings,
    lineOf,
  });
  if (!block?.closed) return unread([]);
  const broken = 'fix the YAML of the block';
  // The errors after the first mostly follow from it.
  const [error] = block.document.errors;
  if (error) {
    return unread([refused(error.message.split('\n')[0]!, broken, lineAt(error.pos[0]))]);
  }
  try {
    block.document.toJS();
  } catch (error) {
    return unread([refused((error as Error).message, broken, lineOf(['steps']))]);
  }
  const { list } = block;
  const written = 'write steps: as a list, each step starting with - id:';
  if (!Array.isArray(list)) {
    return unread([refused('is not a list', written, lineOf(['steps']))]);
  }
  if (list.length === 0) return unread([refused('has no step', written, lineOf(['steps']))]);

  const drafts: DraftStep[] = [];
  const problems: Placed[] = [...around];
  const seen = new Set<string>();
  for (const [index, value] of list.entries()) {
    const id = (value as { id?: unknown } | null)?.id;
    const named = typeof id === 'string' && id !== '';
    const draft = {
      index,
      label: named ? id : `#${index + 1}`,
      fields: readableStepFields(value),
      written: value as unknown,
    };
    const found: Placed[] = shapeProblems(value, draft);
    if (seen.has(draft.label)) {
      found.push({
        step: draft.label,
        field: 'id',
        message: 'is used twice',
        fix: 'give this step an id no other step has',
      });
    }
    seen.add(draft.label);
    drafts.push(draft);
    problems.push(
      ...found.map((problem) => ({
        ...problem,
        index,
        fix: problem.fix ?? shapeFix(problem.field, problem.message),
      })),
    );
  }
  const read: ReadPlan = { drafts, problems, warnings, lineOf };
  read.problems = withLines([...problems, ...linkProblems(drafts)], read);
  return read;
}

const BLANK = { goal: '-', why: '-', done: '-' };

// The steps of a refused block that can be drawn, one per id.
function drawable(drafts: readonly DraftStep[]): Map<string, DraftStep> {
  const kept = new Map<string, DraftStep>();
  for (const draft of drafts) {
    if (STEP_ID.test(draft.label) && !kept.has(draft.label)) kept.set(draft.label, draft);
  }
  return kept;
}

/** The written steps a refused block cannot show, each with what is wrong with it. */
export function undrawnSteps(
  { drafts, lineOf }: ReadPlan,
  problems: readonly Placed[],
  warnings: readonly Placed[],
): UndrawnStep[] {
  const kept = new Set(drawable(drafts).values());
  return drafts
    .filter((draft) => !kept.has(draft))
    .map(({ index, label, fields }) => {
      const own = (list: readonly Placed[]) =>
        list.filter((one) => one.index === index).map(({ index: _index, ...one }) => one);
      const noted = own(warnings);
      return {
        title: fields.title ?? label,
        line: lineOf(['steps', index]),
        problems: own(problems),
        ...(noted.length > 0 ? { warnings: noted } : {}),
      };
    });
}

/** The steps of a refused block that can still be shown, their links to missing steps left out. */
export function draftSteps({ drafts }: ReadPlan): Step[] {
  const kept = drawable(drafts);
  const known = (id: string) => id !== undefined && kept.has(id);
  return [...kept.values()].map(({ label, fields }) => {
    const { deps, target, continue: from, loop, ...rest } = fields;
    const aimed = target === 'job' || target?.startsWith('main:') || (target && known(target));
    return {
      ...rest,
      id: label,
      title: fields.title ?? label,
      brief: fields.brief ?? BLANK,
      ...(deps ? { deps: deps.filter((id) => id !== label && known(id)) } : {}),
      ...(aimed && target !== label ? { target } : {}),
      ...(from && from !== label && known(from) ? { continue: from } : {}),
      ...(loop?.back && loop.back !== label && known(loop.back)
        ? { loop: { ...loop, back: loop.back } }
        : {}),
    };
  });
}

export function planResult(
  read: ReadPlan,
  problems: readonly Placed[],
  warnings: readonly Placed[] = [],
): PlanSteps {
  const ordered = (list: readonly Placed[]): StepProblem[] =>
    list
      .map(({ index: _index, ...problem }) => problem)
      .sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  const all = [...read.warnings, ...warnings];
  const noted = all.length > 0 ? { warnings: ordered(all) } : {};
  if (problems.length > 0) return { problems: ordered(problems), ...noted };
  // Only examples.
  if (read.drafts.length === 0) return noted;
  const steps = read.drafts.map(({ fields }) => fields as Step);
  return { steps: plannedSteps(steps), ...noted };
}
