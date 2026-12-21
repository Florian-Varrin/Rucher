import type {
  AgentMode,
  AttachmentInput,
  Effort,
  HarnessId,
  MethodParams,
  MethodResult,
} from '@rucher/protocol';

export type Suggestion = MethodResult<'launch.suggest'>;
export type KindRow = MethodResult<'kinds.list'>['kinds'][number];
export type WorkflowRow = MethodResult<'workflows.list'>['workflows'][number];

export interface LaunchForm {
  task: string;
  name: string;
  // A kind or a workflow.
  pick: string;
  // The run of a workflow whose next step this launch takes.
  workflowRun: number | null;
  // The agent it works on, for a spawn from a finished agent.
  target: string | null;
  // null: what launch.suggest resolves.
  mode: AgentMode | null;
  harness: HarnessId | null;
  model: string;
  effort: Effort | null;
  repo: string | null;
  mission: string;
  attachments: AttachmentInput[];
}

export function emptyForm(): LaunchForm {
  return {
    task: '',
    name: '',
    pick: '',
    workflowRun: null,
    target: null,
    mode: null,
    harness: null,
    model: '',
    effort: null,
    repo: null,
    mission: '',
    attachments: [],
  };
}

const NAME_WORDS = 3;
// Carnet refuses a name that holds a kind word: these read as built-in kinds beside names and abbrs.
const KIND_ALIASES = ['impl', 'implementation', 'planning', 'analyze', 'analysis', 'an'];

export function kindWords(kinds: readonly KindRow[]): Set<string> {
  return new Set([
    ...kinds.flatMap((row) => [row.name, ...(row.abbr ? [row.abbr] : [])]),
    ...KIND_ALIASES,
  ]);
}

export function nameFromTask(task: string, skip: ReadonlySet<string> = new Set()): string {
  return task
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !skip.has(word))
    .slice(0, NAME_WORDS)
    .join('-');
}

// Carnet refuses a name an open agent of the session holds.
export function freshName(base: string, taken: ReadonlySet<string>): string {
  if (!base || !taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function suggestParams(
  session: string,
  form: LaunchForm,
): MethodParams<'launch.suggest'> | null {
  if (!form.pick && form.workflowRun === null) return null;
  return {
    session,
    ...(form.pick ? { kind: form.pick } : {}),
    ...(form.workflowRun !== null ? { workflowRun: form.workflowRun } : {}),
    ...(form.mode ? { mode: form.mode } : {}),
    ...(form.harness ? { harness: form.harness } : {}),
    ...(form.model.trim() ? { model: form.model.trim() } : {}),
    ...(form.effort ? { effort: form.effort } : {}),
    ...(form.repo ? { repo: form.repo } : {}),
    ...(form.task.trim() ? { task: form.task.trim() } : {}),
    ...(form.attachments.length > 0 ? { attachments: form.attachments } : {}),
  };
}

// Why the card cannot launch yet; agent.create gives the rest.
export function launchProblem(form: LaunchForm, suggestion: Suggestion | null): string | null {
  if (!form.task.trim()) return 'Write the task';
  if (!form.name.trim()) return 'Name the agent';
  if (!suggestion) return 'Pick a kind or a workflow';
  if (suggestion.mode === 'cold' && !form.mission.trim()) return 'A cold agent needs a mission';
  if (suggestion.repos.length > 1 && !form.repo) return 'Pick a repo';
  return suggestion.problems[0] ?? null;
}

// The mode is the suggestion's, so the agent starts as the card shows it.
export function createParams(
  session: string,
  form: LaunchForm,
  suggestion: Suggestion,
): MethodParams<'agent.create'> {
  return {
    session,
    name: form.name.trim(),
    task: form.task.trim(),
    ...(form.pick ? { kind: form.pick } : {}),
    ...(form.workflowRun !== null ? { workflowRun: form.workflowRun } : {}),
    ...(form.target ? { target: form.target } : {}),
    mode: suggestion.mode,
    ...(form.harness ? { harness: form.harness } : {}),
    ...(form.model.trim() ? { model: form.model.trim() } : {}),
    ...(form.effort ? { effort: form.effort } : {}),
    ...(form.repo ? { repo: form.repo } : {}),
    ...(suggestion.mode === 'cold' ? { mission: form.mission.trim() } : {}),
    ...(form.attachments.length > 0 ? { attachments: form.attachments } : {}),
  };
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

// The interactive card's line: `cache · plan · fork · claude-code/opus · high · ctx main 38k`.
export function summaryLine(form: LaunchForm, suggestion: Suggestion): string {
  const kind = suggestion.workflow
    ? `${suggestion.workflow} › ${suggestion.kind}`
    : suggestion.kind;
  const run = suggestion.model ? `${suggestion.harness}/${suggestion.model}` : suggestion.harness;
  return [
    form.name.trim() || '…',
    kind,
    suggestion.mode,
    run,
    suggestion.effort,
    suggestion.mainContext && `ctx main ${formatTokens(suggestion.mainContext.tokens)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

// A kind whose chain reaches plan produces a plan to attach.
export function plansKinds(kinds: readonly KindRow[]): Set<string> {
  const extendsOf = new Map(kinds.map((row) => [row.name, row.extends]));
  const plans = new Set<string>();
  for (const row of kinds) {
    const seen = new Set<string>();
    for (let name: string | null | undefined = row.name; name && !seen.has(name);) {
      if (name === 'plan') plans.add(row.name);
      seen.add(name);
      name = extendsOf.get(name);
    }
  }
  return plans;
}

export interface AttachmentOption {
  key: string;
  label: string;
  attachment: AttachmentInput;
}

// What the session's agents hand on: a report, the For the main section, a plan.
export function agentAttachments(
  agents: readonly { name: string; kind: string; reportPath: string | null }[],
  plans: ReadonlySet<string>,
): AttachmentOption[] {
  return agents
    .filter((agent) => agent.reportPath)
    .flatMap((agent): AttachmentOption[] => [
      ...(plans.has(agent.kind)
        ? [
            {
              key: `plan:${agent.name}`,
              label: `the plan of ${agent.name}`,
              attachment: { type: 'deliverable', agent: agent.name, section: 'plan' } as const,
            },
          ]
        : []),
      {
        key: `report:${agent.name}`,
        label: `the report of ${agent.name}`,
        attachment: { type: 'deliverable', agent: agent.name, section: 'report' },
      },
      {
        key: `for_main:${agent.name}`,
        label: `For the main of ${agent.name}`,
        attachment: { type: 'for_main', agent: agent.name },
      },
    ]);
}

export function attachmentKey(attachment: AttachmentInput): string {
  switch (attachment.type) {
    case 'deliverable':
      return `${attachment.section}:${String(attachment.agent)}`;
    case 'for_main':
      return `for_main:${String(attachment.agent)}`;
    case 'doc':
      return `doc:${attachment.path}`;
    case 'ref':
      return `ref:${attachment.id}`;
    case 'findings':
      return `findings:${String(attachment.review)}:${attachment.n.join(',')}`;
  }
}
