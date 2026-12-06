import {
  type Deliverable,
  GESTURE_DELIVERABLE,
  type KindAccess,
  type KindDefinition,
  KindDefinitionSchema,
  type KindFields,
  KindFieldsSchema,
  parseThen,
  type Produces,
} from '@rucher/protocol';
import { CarnetError } from './errors.ts';
import { definitionDirectories, type Layered, loadLayered, type Resolved } from './layers.ts';
import { BUILT_IN_KINDS } from './prompt/kinds.ts';
import { kindTag } from './status/model.ts';
import type { Workspace } from './workspace/workspace.ts';

export const KINDS_DIRECTORY = 'kinds';

export interface BuiltInKind {
  name: string;
  fields: KindFields;
  contract: string;
}

export type KindRegistry = Layered<KindFields>;

export function kindDirectories(
  env: NodeJS.ProcessEnv = process.env,
  workspace?: Pick<Workspace, 'definition'> | null,
): { layer: 'user' | 'workspace'; path: string }[] {
  return definitionDirectories(KINDS_DIRECTORY, env, workspace);
}

export function builtInKind(name: string): BuiltInKind | undefined {
  return BUILT_IN_KINDS.find((kind) => kind.name === name);
}

function kindFields(meta: Record<string, unknown>): KindFields {
  const parsed = KindFieldsSchema.safeParse(meta);
  if (parsed.success) return parsed.data;
  throw new Error(
    parsed.error.issues
      .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ` : '') + issue.message)
      .join('; '),
  );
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

/** The built-in whose cold agent runs this kind: the end of its extends chain, when it names one. */
export function kindRoot(resolved: Resolved<KindFields>): string | undefined {
  const last = resolved.chain.at(-1)?.name;
  return last && builtInKind(last) ? last : undefined;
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
  if (fixed?.includes('worktree') && access.includes('read-only')) {
    problems.push('produces worktree needs access worktree only');
  }
  const possible = possibleDeliverables(fields.produces);
  if (
    !fixed &&
    Array.isArray(possible) &&
    possible.includes('worktree') &&
    !access.includes('worktree')
  ) {
    problems.push('declares a worktree its read-only access never allows');
  }
  for (const gesture of fields.supervisor ?? []) {
    const deliverable = GESTURE_DELIVERABLE[gesture];
    if (!mayProduce(fields.produces, deliverable)) {
      problems.push(`supervisor ${gesture} needs produces ${deliverable}`);
    }
  }
  for (const text of fields.then ?? []) {
    const step = parseThen(text);
    if (step?.primitive === 'apply' && !mayProduce(fields.produces, 'worktree')) {
      problems.push('then apply needs produces worktree');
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
  env: NodeJS.ProcessEnv = process.env,
  workspace?: Pick<Workspace, 'definition'> | null,
): KindRegistry {
  return loadLayered<KindFields>({
    builtIns: BUILT_IN_KINDS.map((kind) => ({
      name: kind.name,
      value: kind.fields,
      body: kind.contract,
    })),
    directories: kindDirectories(env, workspace),
    parse: (meta) => kindFields(meta),
    merge: (base, child) => ({ ...base, ...child }),
    check: kindProblemsOf,
    checkAll: crossKindProblems,
    fallback: true,
  });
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
    target: fields.target ?? 'none',
    produces: fields.produces,
    ...(fields.supervisor ? { supervisor: fields.supervisor } : {}),
    ...(fields.then ? { then: fields.then } : {}),
    contract: resolved.chain.find((definition) => definition.body)?.body ?? '',
  });
}

export function requireKind(kinds: KindRegistry, name: string): KindDefinition {
  const resolved = kinds.resolved.get(name);
  if (resolved) return kindSnapshot(resolved);
  const problem = kinds.problems.find((candidate) => candidate.name === name);
  throw new CarnetError(
    'INVALID_KIND',
    problem
      ? `kind ${name} (${problem.path ?? problem.layer}): ${problem.message}`
      : `No kind named ${name}: ${[...kinds.resolved.keys()].join(', ')}`,
  );
}

/** An agent's kind as snapshotted when it started or was last promoted. */
export function kindDefOf(agent: { name: string; kindDef: unknown }): KindDefinition {
  const parsed = KindDefinitionSchema.safeParse(agent.kindDef);
  if (parsed.success) return parsed.data;
  throw new CarnetError('INVALID_KIND', `${agent.name} has no readable kind definition`);
}

export function agentTag(agent: { name: string; kindDef: unknown }): string {
  return kindTag(kindDefOf(agent).abbr);
}
