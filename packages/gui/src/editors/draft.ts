import type {
  AgentMode,
  Deliverable,
  DeliverLevel,
  DeliverTarget,
  KindAccess,
  SupervisorGesture,
} from '@rucher/protocol';

// The editors' forms over a definition file's own frontmatter. A field left out is not set by the
// file, so it comes from the definition it extends.

export type Category = 'kinds' | 'workflows';
export type EditableLayer = 'user' | 'workspace';

export interface ProducesForm {
  declared: boolean;
  // With declared: any deliverable, the `free` kind's `declared: all`.
  all: boolean;
  list: Deliverable[];
}

export interface KindForm {
  abbr?: string;
  mode?: AgentMode;
  access?: KindAccess[];
  target?: 'required' | 'none';
  produces?: ProducesForm;
  supervisor?: SupervisorGesture[];
  then?: string[];
  deliver?: { level: DeliverLevel; target: DeliverTarget };
}

export type KindKey = keyof KindForm;
export const KIND_KEYS: readonly KindKey[] = [
  'abbr',
  'mode',
  'access',
  'target',
  'produces',
  'supervisor',
  'then',
  'deliver',
];

export interface StepForm {
  kind?: string;
  via?: 'promote' | 'spawn';
  then?: string;
  // `harness` or `harness/model`, as a kind file writes it.
  run?: string;
  mode?: AgentMode;
  loop?: { back: string; rounds?: number; exhausted?: string };
}

export interface WorkflowForm {
  steps?: StepForm[];
}

export interface Draft {
  category: Category;
  layer: EditableLayer;
  name: string;
  extends: string;
  kind: KindForm;
  workflow: WorkflowForm;
  body: string;
  // No file yet: name and layer can still change.
  isNew: boolean;
}

function list<T>(value: unknown): T[] {
  if (Array.isArray(value)) return [...(value as T[])];
  return value === undefined ? [] : [value as T];
}

function producesForm(value: unknown): ProducesForm {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const declared = (value as { declared: unknown }).declared;
    return declared === 'all'
      ? { declared: true, all: true, list: [] }
      : { declared: true, all: false, list: list(declared) };
  }
  return { declared: false, all: false, list: list(value) };
}

function runText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return undefined;
  const { harness, model } = value as { harness?: string; model?: string };
  if (harness) return model ? `${harness}/${model}` : harness;
  return model;
}

export function kindForm(fields: Record<string, unknown>): KindForm {
  const form: KindForm = {};
  if (typeof fields.abbr === 'string') form.abbr = fields.abbr;
  if (fields.mode !== undefined) form.mode = fields.mode as AgentMode;
  if (fields.access !== undefined) form.access = list(fields.access);
  if (fields.target !== undefined) form.target = fields.target as 'required' | 'none';
  if (fields.produces !== undefined) form.produces = producesForm(fields.produces);
  if (fields.supervisor !== undefined) form.supervisor = list(fields.supervisor);
  if (fields.then !== undefined) form.then = list(fields.then);
  if (fields.deliver !== undefined) {
    const deliver = fields.deliver;
    form.deliver =
      typeof deliver === 'string'
        ? { level: deliver as DeliverLevel, target: 'main' }
        : { target: 'main', ...(deliver as { level: DeliverLevel; target?: DeliverTarget }) };
  }
  return form;
}

export function kindFields(form: KindForm): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (form.abbr !== undefined) fields.abbr = form.abbr;
  if (form.mode !== undefined) fields.mode = form.mode;
  if (form.access !== undefined) {
    fields.access = form.access.length === 1 ? form.access[0] : [...form.access];
  }
  if (form.target !== undefined) fields.target = form.target;
  if (form.produces !== undefined) {
    const { declared, all, list: deliverables } = form.produces;
    fields.produces = declared ? { declared: all ? 'all' : [...deliverables] } : [...deliverables];
  }
  if (form.supervisor !== undefined) fields.supervisor = [...form.supervisor];
  if (form.then !== undefined) fields.then = form.then.map((line) => line.trim()).filter(Boolean);
  if (form.deliver !== undefined) fields.deliver = { ...form.deliver };
  return fields;
}

/** What a field starts as once the form sets it: the value it resolves to, else an empty one. */
export function kindFieldStart(key: KindKey, resolved: Record<string, unknown>): KindForm[KindKey] {
  const form = kindForm(resolved);
  if (form[key] !== undefined) return form[key];
  const empty: Required<KindForm> = {
    abbr: '',
    mode: 'fork',
    access: ['read-only'],
    target: 'none',
    produces: { declared: false, all: false, list: ['report'] },
    supervisor: [],
    then: [],
    deliver: { level: 'apply', target: 'main' },
  };
  return structuredClone(empty[key]);
}

function stepForm(step: Record<string, unknown>): StepForm {
  const form: StepForm = {};
  if (typeof step.kind === 'string') form.kind = step.kind;
  if (step.via !== undefined) form.via = step.via as 'promote' | 'spawn';
  if (typeof step.then === 'string') form.then = step.then;
  const run = runText(step.run);
  if (run !== undefined) form.run = run;
  if (step.mode !== undefined) form.mode = step.mode as AgentMode;
  if (step.loop && typeof step.loop === 'object')
    form.loop = { ...(step.loop as StepForm['loop'])! };
  return form;
}

export function workflowForm(fields: Record<string, unknown>): WorkflowForm {
  return Array.isArray(fields.steps)
    ? { steps: (fields.steps as Record<string, unknown>[]).map(stepForm) }
    : {};
}

function stepFields(step: StepForm): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (step.kind) fields.kind = step.kind;
  if (step.via) fields.via = step.via;
  if (step.then?.trim()) fields.then = step.then.trim();
  if (step.run?.trim()) fields.run = step.run.trim();
  if (step.mode) fields.mode = step.mode;
  if (step.loop) {
    fields.loop = {
      back: step.loop.back.trim(),
      ...(step.loop.rounds === undefined ? {} : { rounds: step.loop.rounds }),
      ...(step.loop.exhausted?.trim() ? { exhausted: step.loop.exhausted.trim() } : {}),
    };
  }
  return fields;
}

export function workflowFields(form: WorkflowForm): Record<string, unknown> {
  return form.steps === undefined ? {} : { steps: form.steps.map(stepFields) };
}

export function draftFields(draft: Draft): Record<string, unknown> {
  return draft.category === 'kinds' ? kindFields(draft.kind) : workflowFields(draft.workflow);
}

/** The params of `kinds.check|save` and `workflows.check|save`, without the workspace. */
export function draftParams(draft: Draft) {
  return {
    layer: draft.layer,
    name: draft.name.trim(),
    ...(draft.extends.trim() ? { extends: draft.extends.trim() } : {}),
    fields: draftFields(draft),
    body: draft.body,
  };
}

export function newDraft(
  category: Category,
  layer: EditableLayer,
  file?: { name: string; extends: string | null; fields: Record<string, unknown>; body: string },
): Draft {
  const fields = file?.fields ?? {};
  return {
    category,
    layer,
    name: file?.name ?? '',
    extends: file?.extends ?? '',
    kind: category === 'kinds' ? kindForm(fields) : {},
    workflow: category === 'workflows' ? workflowForm(fields) : {},
    body: file?.body ?? '',
    isNew: file === undefined,
  };
}
