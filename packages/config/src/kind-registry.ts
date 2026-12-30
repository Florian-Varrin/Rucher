import {
  type Deliverable,
  deliverProblem,
  GESTURE_DELIVERABLE,
  type KindAccess,
  type KindDefinition,
  type KindDraftDefinition,
  KindDefinitionSchema,
  type KindFields,
  KIND_DEFAULTS,
  KindFieldsSchema,
  parseThen,
  type Produces,
  RucherError,
} from '@rucher/protocol';
import {
  type DefinitionOwner,
  definitionDirectories,
  type DraftFile,
  type Layered,
  loadLayered,
  type Resolved,
} from './layers.ts';
import { removedWorkflowNames, removedWorkflowSentence } from './removed-workflows.ts';
import { BUILT_IN_KINDS } from './generated/kinds.ts';
import { renamedInKind } from './renamed.ts';

export const KINDS_DIRECTORY = 'kinds';

export interface BuiltInKind {
  name: string;
  fields: KindFields;
  contract: string;
}

export type KindRegistry = Layered<KindFields> & {
  /** Names that were workflows, told apart from a mistyped kind; read when one is asked for. */
  removed?: () => ReadonlySet<string>;
};

// One registry per load kept in the cache: a caller compares them to know that nothing changed.
const registries = new WeakMap<Layered<KindFields>, KindRegistry>();

export function kindDirectories(
  userFolder: string,
  workspace?: DefinitionOwner | null,
): { layer: 'user' | 'workspace'; path: string }[] {
  return definitionDirectories(KINDS_DIRECTORY, userFolder, workspace);
}

export function builtInKind(name: string): BuiltInKind | undefined {
  return BUILT_IN_KINDS.find((kind) => kind.name === name);
}

function kindFields(meta: Record<string, unknown>): KindFields {
  const renamed = renamedInKind(meta);
  if (renamed.length) throw new Error(renamed.join('; '));
  const parsed = KindFieldsSchema.safeParse(meta);
  if (parsed.success) return parsed.data;
  throw new Error(
    parsed.error.issues
      .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ` : '') + issue.message)
      .join('; '),
  );
}

function kindFieldsPartial(meta: Record<string, unknown>): KindFields {
  const fields: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(KindFieldsSchema.shape)) {
    if (meta[key] === undefined) continue;
    const parsed = schema.safeParse(meta[key]);
    if (parsed.success) fields[key] = parsed.data;
  }
  return fields as KindFields;
}

function accessList(fields: KindFields): KindAccess[] {
  return fields.access === undefined ? [] : [fields.access].flat();
}

/** What an agent of this kind may hand in, before its access filters it. */
function possibleDeliverables(produces: Produces | undefined): readonly Deliverable[] | 'all' {
  if (produces === undefined) return [];
  if (Array.isArray(produces)) return produces;
  return produces.declared;
}

function mayProduce(produces: Produces | undefined, deliverable: Deliverable): boolean {
  const possible = possibleDeliverables(produces);
  return possible === 'all' || possible.includes(deliverable);
}

function isDeclaredAll(fields: KindFields | undefined): boolean {
  const produces = fields?.produces;
  return produces !== undefined && !Array.isArray(produces) && produces.declared === 'all';
}

// Built-in names a user's kind may have had first: it is the built-in one only by extending it.
const ADDED_LATER: ReadonlySet<string> = new Set(['verify', 'spec-index']);

/** The built-in whose cold agent runs this kind: the end of its extends chain, when it names one. */
export function kindRoot(resolved: Resolved<KindFields>): string | undefined {
  const last = resolved.chain.at(-1);
  if (!last || !builtInKind(last.name)) return undefined;
  return last.layer === 'built-in' || !ADDED_LATER.has(last.name) ? last.name : undefined;
}

function kindProblemsOf(
  fields: KindFields,
  name: string,
  resolved: Resolved<KindFields>,
): string[] {
  const problems: string[] = [];
  const fixed = Array.isArray(fields.produces) ? fields.produces : undefined;
  const required: (keyof KindFields)[] = ['abbr', 'mode', 'access', 'produces'];
  if (fixed) required.push('supervisor', 'then');
  for (const key of required) {
    if (fields[key] === undefined) problems.push(`${key} is required`);
  }
  const base = resolved.chain.slice(1).find((definition) => isDeclaredAll(definition.value));
  if (base) {
    problems.push(`extends ${base.name}, whose open deliverable is no base for another kind`);
  }
  const access = accessList(fields);
  if (fixed?.includes('changes') && access.includes('read-only')) {
    problems.push('produces changes needs access isolated only');
  }
  const possible = possibleDeliverables(fields.produces);
  if (
    !fixed &&
    Array.isArray(possible) &&
    possible.includes('changes') &&
    !access.includes('isolated')
  ) {
    problems.push('declares changes its read-only access never allows');
  }
  for (const gesture of fields.supervisor ?? []) {
    const deliverable = GESTURE_DELIVERABLE[gesture];
    if (!mayProduce(fields.produces, deliverable)) {
      problems.push(`supervisor ${gesture} needs produces ${deliverable}`);
    }
  }
  for (const text of fields.then ?? []) {
    const step = parseThen(text);
    if (step?.primitive === 'apply' && !mayProduce(fields.produces, 'changes')) {
      problems.push('then apply needs produces changes');
    }
    if (step?.primitive === 'waves' && !mayProduce(fields.produces, 'plan')) {
      problems.push('then waves needs produces plan');
    }
    if (step?.primitive === 'resume source' && fields.target !== 'required') {
      problems.push('then resume source needs target: required');
    }
    if (step?.primitive === 'promote' && step.kind === name) {
      problems.push(`then ${text}: a kind never promotes to itself`);
    }
  }
  if (fields.deliver) {
    if (!mayProduce(fields.produces, 'changes')) problems.push('deliver needs produces changes');
    const problem = deliverProblem(fields.deliver);
    if (problem) problems.push(`deliver: ${problem}`);
  }
  const root = kindRoot(resolved);
  if (fields.mode === 'cold' && !root) {
    problems.push('mode cold needs a built-in kind in its extends chain, whose cold agent runs it');
  }
  const rootAccess = root ? accessList(builtInKind(root)!.fields) : [];
  const wider = access.filter((value) => root && !rootAccess.includes(value));
  if (wider.length) {
    problems.push(
      `access ${wider.join(', ')} is wider than ${root}'s (${rootAccess.join(', ')}), whose cold agent runs it`,
    );
  }
  return problems;
}

function hasGesture(fields: KindFields): boolean {
  return !Array.isArray(fields.produces) || (fields.supervisor?.length ?? 0) > 0;
}

function spawnTargets(fields: KindFields): string[] {
  return (fields.then ?? [])
    .map(parseThen)
    .filter((step) => step?.primitive === 'spawn')
    .map((step) => step!.kind!);
}

function crossKindProblems(
  resolved: ReadonlyMap<string, Resolved<KindFields>>,
): { name: string; message: string }[] {
  const issues: { name: string; message: string }[] = [];
  for (const [name, kind] of resolved) {
    for (const text of kind.value.then ?? []) {
      const step = parseThen(text);
      if (step?.kind && !resolved.has(step.kind)) {
        issues.push({ name, message: `then ${text}: no kind named ${step.kind}` });
      }
    }
  }
  if (issues.length) return issues;
  // Spawns between kinds that wait for no gesture would chain agents with nobody in between.
  const silent = (name: string) => {
    const kind = resolved.get(name);
    return kind !== undefined && !hasGesture(kind.value);
  };
  const cycleFrom = (start: string): string[] | undefined => {
    const walk = (name: string, path: string[]): string[] | undefined => {
      for (const next of spawnTargets(resolved.get(name)!.value).filter(silent)) {
        if (next === start) return [...path, next];
        if (!path.includes(next)) {
          const found = walk(next, [...path, next]);
          if (found) return found;
        }
      }
      return undefined;
    };
    return walk(start, [start]);
  };
  for (const name of resolved.keys()) {
    if (!silent(name)) continue;
    const cycle = cycleFrom(name);
    if (cycle) {
      issues.push({
        name,
        message: `spawn cycle with no supervisor gesture: ${cycle.join(' → ')}`,
      });
    }
  }
  return issues;
}

/** Built-in, user then workspace kinds; an invalid one gives way to the valid one below it. */
export function loadKinds(
  userFolder: string,
  workspace?: DefinitionOwner | null,
  draft?: DraftFile,
): KindRegistry {
  const layered = loadLayered<KindFields>({
    builtIns: BUILT_IN_KINDS.map((kind) => ({
      name: kind.name,
      value: kind.fields,
      body: kind.contract,
    })),
    directories: kindDirectories(userFolder, workspace),
    parse: (meta) => kindFields(meta),
    parsePartial: kindFieldsPartial,
    merge: (base, child) => ({ ...base, ...child }),
    check: kindProblemsOf,
    checkAll: crossKindProblems,
    fallback: true,
    draft,
  });
  let registry = registries.get(layered);
  if (!registry) {
    registry = { ...layered, removed: () => removedWorkflowNames(userFolder, workspace) };
    registries.set(layered, registry);
  }
  return registry;
}

/** The kinds a kind extends, nearest first, without itself. */
export function kindBases(kinds: KindRegistry, name: string): string[] {
  const chain = kinds.resolved.get(name)?.chain.map((definition) => definition.name) ?? [];
  return [...new Set(chain)].filter((base) => base !== name);
}

/** The resolved definition an agent keeps: later edits of the kind never change it. */
export function kindSnapshot(resolved: Resolved<KindFields>): KindDefinition {
  const fields = resolved.value;
  const root = kindRoot(resolved);
  return KindDefinitionSchema.parse({
    name: resolved.name,
    layer: resolved.layer,
    ...(root ? { root } : {}),
    abbr: fields.abbr,
    mode: fields.mode,
    access: accessList(fields),
    target: fields.target ?? KIND_DEFAULTS.target,
    produces: fields.produces,
    ...(fields.supervisor ? { supervisor: fields.supervisor } : {}),
    ...(fields.then ? { then: fields.then } : {}),
    ...(fields.deliver ? { deliver: fields.deliver } : {}),
    ...(fields.level ? { level: fields.level } : {}),
    contract: resolved.chain.find((definition) => definition.body)?.body ?? '',
  });
}

/** What a definition holds once merged with its bases, fields still missing left out. */
export function kindMerged(resolved: Resolved<KindFields>): KindDraftDefinition {
  const fields = resolved.value;
  const root = kindRoot(resolved);
  const defined = {
    root,
    abbr: fields.abbr,
    mode: fields.mode,
    access: fields.access === undefined ? undefined : accessList(fields),
    produces: fields.produces,
    supervisor: fields.supervisor,
    then: fields.then,
    deliver: fields.deliver,
    level: fields.level,
  };
  return {
    name: resolved.name,
    layer: resolved.layer,
    ...Object.fromEntries(Object.entries(defined).filter(([, value]) => value !== undefined)),
    target: fields.target ?? KIND_DEFAULTS.target,
    contract: resolved.chain.find((definition) => definition.body)?.body ?? '',
  };
}

export function requireKind(kinds: KindRegistry, name: string): KindDefinition {
  const resolved = kinds.resolved.get(name);
  if (resolved) return kindSnapshot(resolved);
  const problem = kinds.problems.find((candidate) => candidate.name === name);
  throw new RucherError(
    'INVALID_KIND',
    problem
      ? `kind ${name} (${problem.path ?? problem.layer}): ${problem.message}`
      : kinds.removed?.().has(name)
        ? removedWorkflowSentence(name)
        : `No kind named ${name}: ${[...kinds.resolved.keys()].join(', ')}`,
  );
}
