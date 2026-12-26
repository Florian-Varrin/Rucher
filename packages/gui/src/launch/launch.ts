import {
  type AgentMode,
  type AttachmentInput,
  type ChainStep,
  CLEARABLE_LAUNCH_FIELDS,
  type DeliverInput,
  type Effort,
  EFFORTS,
  type HarnessId,
  type LaunchProposalView,
  type MethodParams,
  type MethodResult,
} from '@rucher/protocol';

export type Suggestion = MethodResult<'launch.suggest'>;
export type KindRow = MethodResult<'kinds.list'>['kinds'][number];
export type WorkflowRow = MethodResult<'workflows.list'>['workflows'][number];

export interface LaunchForm {
  // The instruction: what the human wrote, and a direct launch's brief.
  task: string;
  // The one-line label of the agent; empty until the suggestion gives it.
  label: string;
  name: string;
  // A kind or a workflow.
  pick: string;
  // The preset of a proposal, which needs no pick.
  preset: string | null;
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
  deliver: DeliverInput | null;
  // The steps after the pick, fixed now; null: none.
  then: ChainStep[] | null;
}

export function emptyForm(): LaunchForm {
  return {
    task: '',
    label: '',
    name: '',
    pick: '',
    preset: null,
    workflowRun: null,
    target: null,
    mode: null,
    harness: null,
    model: '',
    effort: null,
    repo: null,
    mission: '',
    attachments: [],
    deliver: null,
    then: null,
  };
}

export function suggestParams(
  session: string,
  form: LaunchForm,
  // The mission as the human edited it: a blank one is a problem the server reports.
  mission?: string,
): MethodParams<'launch.suggest'> | null {
  if (!form.pick && !form.preset && form.workflowRun === null) return null;
  return {
    session,
    ...(form.preset ? { preset: form.preset } : {}),
    ...(form.pick ? { kind: form.pick } : {}),
    ...(form.workflowRun !== null ? { workflowRun: form.workflowRun } : {}),
    ...(form.mode ? { mode: form.mode } : {}),
    ...(form.harness ? { harness: form.harness } : {}),
    ...(form.model.trim() ? { model: form.model.trim() } : {}),
    ...(form.effort ? { effort: form.effort } : {}),
    ...(form.repo ? { repo: form.repo } : {}),
    ...(form.task.trim() ? { task: form.task.trim() } : {}),
    ...(form.target ? { target: form.target } : {}),
    ...(form.attachments.length > 0 ? { attachments: form.attachments } : {}),
    ...(form.then ? { then: form.then } : {}),
    ...(mission !== undefined ? { mission } : {}),
  };
}

function filled(value: LaunchForm[keyof LaunchForm]): boolean {
  return Array.isArray(value) ? value.length > 0 : !!value;
}

// What the proposal gave and the human took out.
function clearedFields(given: LaunchForm, form: LaunchForm) {
  return CLEARABLE_LAUNCH_FIELDS.filter((key) => filled(given[key]) && !filled(form[key]));
}

// The mode is the suggestion's, so the agent starts as the proposal shows it; a preset's is left to
// the server, which would otherwise take it as chosen at launch.
export function createParams(
  session: string,
  form: LaunchForm,
  suggestion: Suggestion,
  proposal?: number | null,
  // The form as the proposal filled it, and the version of what it showed.
  opened?: { given: LaunchForm; version?: string | undefined },
): MethodParams<'agent.create'> {
  const cleared = proposal && opened ? clearedFields(opened.given, form) : [];
  // A fork would else take the proposal's own words over the edited ones.
  const mission =
    suggestion.mode === 'cold' || (proposal && form.mission.trim())
      ? { mission: form.mission.trim() }
      : {};
  return {
    session,
    name: form.name.trim(),
    ...(form.label.trim() ? { task: form.label.trim() } : {}),
    ...(form.pick ? { kind: form.pick } : {}),
    ...(form.preset ? { preset: form.preset } : {}),
    ...(form.workflowRun !== null ? { workflowRun: form.workflowRun } : {}),
    ...(form.then ? { then: form.then } : {}),
    ...(form.target ? { target: form.target } : {}),
    ...(!form.preset || form.mode ? { mode: suggestion.mode } : {}),
    ...(form.harness ? { harness: form.harness } : {}),
    ...(form.model.trim() ? { model: form.model.trim() } : {}),
    ...(form.effort ? { effort: form.effort } : {}),
    ...(form.repo ? { repo: form.repo } : {}),
    ...mission,
    ...(form.attachments.length > 0 ? { attachments: form.attachments } : {}),
    ...(form.deliver ? { deliver: form.deliver } : {}),
    ...(proposal ? { proposal } : {}),
    ...(proposal && opened?.version ? { proposalVersion: opened.version } : {}),
    ...(cleared.length > 0 ? { cleared } : {}),
  };
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

// The interactive proposal's line: `cache · plan · fork · claude-code/opus · high · session ctx 38k`.
export function summaryLine(form: LaunchForm, suggestion: Suggestion): string {
  const kind = suggestion.workflow
    ? `${suggestion.workflow} › ${suggestion.kind}`
    : suggestion.kind;
  const run = suggestion.model ? `${suggestion.harness}/${suggestion.model}` : suggestion.harness;
  return [
    form.name.trim() || '…',
    form.preset && `preset ${form.preset}`,
    kind,
    suggestion.mode,
    run,
    suggestion.effort,
    suggestion.mainContext && `session ctx ${formatTokens(suggestion.mainContext.tokens)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

// Why each value of the run.
export function sourcesLine(suggestion: Suggestion): string | null {
  const { sources } = suggestion;
  if (!sources) return null;
  return (['mode', 'harness', 'model', 'effort'] as const)
    .flatMap((key) => (sources[key] ? [`${key}: ${sources[key]}`] : []))
    .join(' · ');
}

export function sameChain(left: readonly ChainStep[], right: readonly ChainStep[] | null): boolean {
  if (!right || left.length !== right.length) return false;
  return left.every((step, index) => {
    const other = right[index]!;
    return (
      step.kind === other.kind &&
      step.via === other.via &&
      step.mode === other.mode &&
      step.run?.harness === other.run?.harness &&
      step.run?.model === other.run?.model &&
      step.run?.effort === other.run?.effort &&
      step.loop?.rounds === other.loop?.rounds &&
      step.loop?.exhausted === other.loop?.exhausted &&
      Boolean(step.loop) === Boolean(other.loop)
    );
  });
}

// The chains the suggestion offers, and the one the proposal already carries when it is not among
// them, under the label the server gave it.
export function thenChoices(
  suggestion: Suggestion | null,
  then: readonly ChainStep[] | null,
): Suggestion['chains'] {
  const chains = suggestion?.chains ?? [];
  if (!then || !suggestion?.thenLabel || chains.some((chain) => sameChain(chain.then, then))) {
    return chains;
  }
  return [{ label: suggestion.thenLabel, then: [...then] }, ...chains];
}

// The targets the suggestion offers, and the preset one when the server no longer lists it.
export function targetOptions(suggestion: Suggestion | null, current: string | null): string[] {
  const targets = suggestion?.targets ?? [];
  return current && !targets.includes(current) ? [...targets, current] : targets;
}

export const LAUNCH_GROUPS = ['Agents', 'Workflows'] as const;
export type LaunchGroup = (typeof LAUNCH_GROUPS)[number];

export interface LaunchOption {
  // Empty: the main chooses.
  name: string;
  hint: string;
  layer: string | null;
}

// The rows of the first step's list: leaving the choice to the main, then the group's own.
export function launchOptions(
  kinds: readonly KindRow[],
  workflows: readonly WorkflowRow[],
  group: LaunchGroup,
): LaunchOption[] {
  const rows =
    group === 'Agents'
      ? kinds.map((row) => ({ name: row.name, hint: '', layer: row.layer }))
      : workflows.map((row) => ({
          name: row.name,
          hint: (row.steps ?? []).join(' › '),
          layer: row.layer,
        }));
  return [{ name: '', hint: '', layer: null }, ...rows];
}

export function groupOf(
  pick: string,
  kinds: readonly Pick<KindRow, 'name'>[],
  workflows: readonly Pick<WorkflowRow, 'name'>[],
): LaunchGroup {
  const isKind = kinds.some((row) => row.name === pick);
  return !isKind && workflows.some((row) => row.name === pick) ? 'Workflows' : 'Agents';
}

// The next index of a list the arrows walk, stopping at its ends.
export function moveActive(at: number, delta: 1 | -1, count: number): number {
  if (count === 0) return -1;
  return Math.min(count - 1, Math.max(0, at + delta));
}

export function requestParams(
  session: string,
  form: LaunchForm,
): MethodParams<'launch.request'> | null {
  const instruction = form.task.trim();
  if (!instruction) return null;
  return {
    session,
    instruction,
    ...(form.pick ? { kind: form.pick } : {}),
    ...(form.target ? { target: form.target } : {}),
    ...(form.attachments.length > 0 ? { attachments: form.attachments } : {}),
  };
}

export function targetLabel(target: string): string {
  return target === 'main' ? 'uncommitted changes' : target;
}

// The proposal as the main prepared it: the form the confirmation step shows and edits.
export function formFromProposal(proposal: LaunchProposalView): LaunchForm {
  const fields = proposal.fields;
  return {
    ...emptyForm(),
    task: proposal.request.instruction,
    label: fields?.task ?? '',
    name: fields?.name ?? '',
    pick: fields?.kind ?? proposal.request.kind ?? '',
    preset: fields?.preset ?? null,
    workflowRun: fields?.workflowRun ?? null,
    target: fields?.target ?? proposal.request.target ?? null,
    mode: fields?.mode ?? null,
    harness: fields?.harness ?? null,
    model: fields?.model ?? '',
    effort: fields?.effort ?? null,
    repo: fields?.repo ?? null,
    mission: fields?.mission ?? '',
    attachments: fields?.attachments ?? proposal.request.attachments ?? [],
    deliver: fields?.deliver ?? null,
    then: fields?.then ?? null,
  };
}

// What the agent is held to beside its task, as far as the proposal gives it.
export function briefRows(proposal: LaunchProposalView): { label: string; text: string }[] {
  return [
    { label: 'Why', text: proposal.fields?.why },
    { label: 'Done when', text: proposal.fields?.done },
    { label: 'Budget', text: proposal.budgetText },
  ].flatMap(({ label, text }) => (text?.trim() ? [{ label, text: text.trim() }] : []));
}

// The fields the human changed since the proposal filled the form, to carry over a newer one.
export function changedFields(given: LaunchForm, form: LaunchForm): Partial<LaunchForm> {
  const keys = ['target', 'then', 'mode', 'harness', 'model', 'effort', 'repo', 'attachments'];
  const texts = ['task', 'label', 'name', 'mission'];
  return Object.fromEntries(
    ([...keys, ...texts] as (keyof LaunchForm)[])
      .filter((key) => JSON.stringify(form[key]) !== JSON.stringify(given[key]))
      // The suggestion empties a repo the launch cannot use; the human only picks one.
      .filter((key) => key !== 'repo' || form.repo !== null)
      .map((key) => [key, form[key]]),
  );
}

export function requestedProposals(
  view: { proposals: readonly LaunchProposalView[] } | null,
): LaunchProposalView[] {
  return (view?.proposals ?? []).filter((proposal) => proposal.status === 'requested');
}

export function requestedLine(proposal: LaunchProposalView): string {
  return `preparing · ${proposal.label}`;
}

// The models a proposal offers: the harness's, and the chosen one when the harness does not list it.
export function modelChoices(
  suggestion: Suggestion | null,
  current: string,
): { id: string; label: string }[] {
  const models = (suggestion?.models ?? []).map((model) => ({
    id: model.id,
    label: model.label ?? model.id,
  }));
  return current && !models.some((model) => model.id === current)
    ? [{ id: current, label: current }, ...models]
    : models;
}

// The efforts the chosen model takes, all of them when the server does not say, and the chosen one.
export function effortChoices(
  suggestion: Suggestion | null,
  current: Effort | null,
): readonly Effort[] {
  const efforts = suggestion?.modelEfforts ?? EFFORTS;
  return current && !efforts.includes(current) ? [current, ...efforts] : efforts;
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
