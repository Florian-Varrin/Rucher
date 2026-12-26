import { kindDefOf, PresetSnapshotSchema, RucherError } from '@rucher/protocol';
import { exists, stat } from '@rucher/system';
import type { Attachment } from '@rucher/carnet';
import {
  type Agent,
  type AgentContext,
  agentAccess,
  getAgent,
  getAgentById,
  mainTargetRange,
  promotionOf,
  presetOf,
} from '@rucher/carnet';
import type { Ctx } from '@rucher/carnet';
import { type Finding, findingsOf } from '@rucher/carnet';
import { type Question, questionsOf } from '@rucher/carnet';
import { getReference, getRun, listReferences, stepPlaceOf } from '@rucher/carnet';
import { latestPlan, listPlanVersions, type PlanVersion } from '@rucher/carnet';
import { extractSection, keptReportPath, keptReports, readReport } from './report.ts';
import { builtInKind } from '@rucher/config';
import {
  agentTag,
  baseCommitOf,
  BRIEF_WRITING_RULE,
  type PromotedReport,
  type WritePlaces,
} from '@rucher/render';
import { deliverablesOf } from '@rucher/carnet';
import { promotedReport, writePlaces } from './notes.ts';
import type { Carnet } from './carnet.ts';
import { scratchRoots } from './guard.ts';
import { levelsRule } from './levels.ts';

export const FOR_MAIN_SECTIONS = ['for the main', 'pour le main'];
export const PLAN_SECTIONS = ['plan'];

export type BriefPartType =
  | 'workplace'
  | 'target'
  | 'reference'
  | 'deliverable'
  | 'for_main'
  | 'findings';

// Documents and full reports stay files the agent opens; only short extracts carry text.
export interface BriefPart {
  type: BriefPartType;
  title: string;
  path?: string | undefined;
  bytes?: number | null | undefined;
  text?: string | undefined;
  missing?: boolean | undefined;
}

export interface Brief {
  agentId: number;
  name: string;
  kind: string;
  context: AgentContext | null;
  task: string | null;
  mission: string | null;
  // The way of working of the preset it was launched with, as it was then.
  preset?: { name: string; text: string } | undefined;
  contract?: string | undefined;
  // The map of the specs attached for it.
  specs?: string | undefined;
  // For an agent that writes a plan: how to write its steps' briefs, and what their levels may be.
  briefWriting?: string | undefined;
  levels?: string | undefined;
  // Where a read-only agent of a workspace keeps what must survive a compaction.
  notesPath?: string | undefined;
  // A promoted agent of a server session is told it in a message only.
  report?: PromotedReport | undefined;
  // Where a read-only agent may write.
  writes?: WritePlaces | undefined;
  // A cold agent's own contract, when its definition holds another one.
  replacesDefinition?: boolean | undefined;
  // A promoted cold agent's: it still holds the contract it started with.
  replacesEarlier?: boolean | undefined;
  // Set when the mission is the one of this former kind.
  missionOf?: string | undefined;
  // The agent is a loop step of its workflow run, looping with this target.
  loop?: { target: string | null } | undefined;
  parts: BriefPart[];
}

function decisionLines(questions: readonly Question[]): string[] {
  return questions.flatMap((question) => [
    `${question.n}. ${question.text}`,
    `   Recommended: ${question.recommendation}`,
    `   Answered: ${question.answer ?? 'open'}`,
  ]);
}

// The plan as the human validated it: each question beside its answer.
export function planAsAnswered(
  title: string,
  report: string,
  questions: readonly Question[],
): string | undefined {
  const content = planContent(report);
  return content === undefined ? undefined : answeredPlan(title, content, questions);
}

/** The part of a report that is its plan, the one kept in versions. */
export function planContent(report: string): string | undefined {
  const plan = extractSection(report, PLAN_SECTIONS);
  if (plan === undefined) return undefined;
  const understanding = extractSection(report, ['understanding']);
  const lines = understanding === undefined ? [] : ['## Understanding', '', understanding, ''];
  return [...lines, '## Plan', '', plan].join('\n');
}

export function answeredPlan(
  title: string,
  content: string,
  questions: readonly Question[],
): string {
  const lines = [`# ${title}: the plan as answered`, '', content];
  if (questions.length > 0) lines.push('', '## Decisions', '', ...decisionLines(questions));
  return lines.join('\n');
}

function fileBytes(path: string): number | null {
  return exists(path) ? (stat(path)?.size ?? null) : null;
}

function missingPart(type: BriefPartType, title: string): BriefPart {
  return { type, title, missing: true };
}

export function targetText(ctx: Ctx, session: string, target: string): string | undefined {
  const range = mainTargetRange(target);
  if (range !== undefined) {
    return range
      ? `target main, commits ${range}`
      : 'target main, the uncommitted changes of the main repo';
  }
  const agent = getAgent(ctx, session, target);
  if (!agent || (agent.status === 'closed' && agentAccess(agent) !== 'isolated')) return undefined;
  const from = agent.promotedFrom ? `, promoted from ${agent.promotedFrom}` : '';
  const lines = [`target ${target} (${agent.kind}${from}, ${agent.status})`];
  if (agent.task) lines.push(`task: ${agent.task}`);
  // A plan kept in versions is read from them: its report may be behind.
  const versioned = latestPlan(ctx, agent.id) !== undefined;
  if (agent.reportPath && !(versioned && deliverablesOf(agent).includes('plan'))) {
    lines.push(`report: ${agent.reportPath}`);
  }
  if (agent.isolatedSpace) lines.push(`worktree: ${agent.isolatedSpace}`);
  const base = baseCommitOf(agent);
  if (base) lines.push(`base: ${base}`);
  for (const kept of agent.reportPath ? keptReports(agent.reportPath) : []) {
    if (versioned && kept.kind === 'plan') continue;
    lines.push(`${kept.kind}: ${kept.path}`);
  }
  const answered = questionsOf(ctx, agent.id).filter((question) => question.answer);
  if (answered.length) {
    lines.push('answers:');
    for (const question of answered) {
      lines.push(`  ${question.n}. ${question.text} → ${question.answer}`);
    }
  }
  return lines.join('\n');
}

// Whoever judges a plan still being written reads its latest version, any other the approved one.
function versionFor(ctx: Ctx, reader: Agent, source: Agent): PlanVersion | undefined {
  const versions = listPlanVersions(ctx, source.id);
  const judges =
    deliverablesOf(reader).includes('findings') && deliverablesOf(source).includes('plan');
  const approved = versions.findLast((version) => version.frozenAt);
  return (judges ? undefined : approved) ?? versions.at(-1);
}

function planPart(ctx: Ctx, reader: Agent, source: Agent): BriefPart {
  const title = `Plan of ${source.name}`;
  const heading = `${source.name} ${agentTag(source)}`;
  const version = versionFor(ctx, reader, source);
  if (version) {
    const text = answeredPlan(heading, version.content, questionsOf(ctx, source.id));
    return { type: 'deliverable', title, text };
  }
  // Promoted from its plan, an agent keeps it beside the report its new kind overwrites.
  const kept =
    source.reportPath && source.promotedFrom && !deliverablesOf(source).includes('plan')
      ? keptReportPath(source.reportPath, source.promotedFrom)
      : null;
  const path = kept && exists(kept) ? kept : source.reportPath;
  const report = readReport(path);
  const text = report && planAsAnswered(heading, report, questionsOf(ctx, source.id));
  return text && path
    ? { type: 'deliverable', title, path, text }
    : missingPart('deliverable', title);
}

// A target's plan is not attached to the agent that reads its work.
function targetPlanPart(ctx: Ctx, reader: Agent): BriefPart[] {
  const source = reader.target ? getAgent(ctx, reader.session, reader.target) : undefined;
  if (!source || !latestPlan(ctx, source.id)) return [];
  const attached = reader.attachments?.some(
    (attachment) =>
      attachment.type === 'deliverable' &&
      attachment.section === 'plan' &&
      attachment.agent === source.id,
  );
  return attached ? [] : [planPart(ctx, reader, source)];
}

function deliverablePart(
  ctx: Ctx,
  reader: Agent,
  attachment: Extract<Attachment, { type: 'deliverable' }>,
): BriefPart {
  const source = getAgentById(ctx, attachment.agent);
  if (!source) return missingPart('deliverable', `Agent ${attachment.agent}`);
  if (attachment.section === 'plan') return planPart(ctx, reader, source);
  const title = `Report of ${source.name}`;
  const bytes = source.reportPath ? fileBytes(source.reportPath) : null;
  return source.reportPath && bytes !== null
    ? { type: 'deliverable', title, path: source.reportPath, bytes }
    : missingPart('deliverable', title);
}

function forMainPart(ctx: Ctx, agentId: number): BriefPart {
  const source = getAgentById(ctx, agentId);
  const title = `For the main, from ${source?.name ?? `agent ${agentId}`}`;
  const report = readReport(source?.reportPath ?? null);
  const text = report && extractSection(report, FOR_MAIN_SECTIONS);
  return text && source?.reportPath
    ? { type: 'for_main', title, path: source.reportPath, text }
    : missingPart('for_main', title);
}

function findingLines(findings: readonly Finding[]): string[] {
  return findings.flatMap((finding) => {
    const location = finding.location ? ` ${finding.location}` : '';
    const lines = [`${finding.n}. [${finding.severity}]${location} — ${finding.text}`];
    if (finding.fix) lines.push(`   Proposed fix: ${finding.fix}`);
    return lines;
  });
}

function findingsPart(ctx: Ctx, attachment: Extract<Attachment, { type: 'findings' }>): BriefPart {
  const review = getAgentById(ctx, attachment.review);
  if (!review) return missingPart('findings', `Findings of review ${attachment.review}`);
  const findings = findingsOf(ctx, review.id).filter((finding) => attachment.n.includes(finding.n));
  // Promoted to fix them, a review no longer targets what it reviewed.
  const reviewed = review.target ?? promotionOf(ctx, review.id)?.formerTarget;
  const target = reviewed ? targetText(ctx, review.session, reviewed) : undefined;
  const lines = [`From review ${review.name} of ${reviewed ?? 'its target'}.`];
  if (target) lines.push(target);
  lines.push('Findings:', ...findingLines(findings));
  return {
    type: 'findings',
    title: `Findings ${attachment.n.join(', ')} of ${review.name}`,
    path: review.reportPath ?? undefined,
    text: lines.join('\n'),
    missing: findings.length < attachment.n.length || undefined,
  };
}

function referenceParts(ctx: Ctx, agent: Agent): BriefPart[] {
  const ids = (agent.attachments ?? []).flatMap((attachment) =>
    attachment.type === 'ref' ? [attachment.id] : [],
  );
  const references = listReferences(ctx, agent.session, { ids });
  const unknown = ids.filter((id) => !getReference(ctx, id));
  return [
    ...references
      .filter((reference) => !reference.removedAt)
      .map((reference): BriefPart => ({
        type: 'reference',
        title: reference.title ?? 'Reference',
        path: reference.path,
        bytes: reference.bytes,
        missing: reference.missing || undefined,
      })),
    ...unknown.map((id) => missingPart('reference', `Reference ${id}`)),
  ];
}

function placesOf(agent: Agent, host: BriefHost | undefined): Pick<Brief, 'notesPath' | 'writes'> {
  if (!host || agentAccess(agent) !== 'read-only') return {};
  const writes = writePlaces(host.workspace, agent, {
    temporaryRoots: scratchRoots(host.env),
    server: host.sessions.get(agent.session)?.mode === 'server',
  });
  return { writes, ...(writes.notes ? { notesPath: writes.notes } : {}) };
}

function reportOf(agent: Agent, host: BriefHost | undefined): Pick<Brief, 'report'> {
  if (!host?.workspace || !agent.promotedFrom) return {};
  if (host.sessions.get(agent.session)?.mode !== 'server') return {};
  return { report: promotedReport(host.workspace, agent) };
}

type BriefHost = Pick<Carnet, 'workspace' | 'env' | 'sessions'>;

export function buildBrief(ctx: Ctx, agentId: number, host?: BriefHost): Brief {
  const agent = getAgentById(ctx, agentId);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent ${agentId}`);
  const parts: BriefPart[] = [];
  const workplace = [
    agent.isolatedSpace && `worktree: ${agent.isolatedSpace}`,
    baseCommitOf(agent) && `base: ${baseCommitOf(agent)}`,
    agent.sandbox && `sandbox: ${agent.sandbox}`,
  ].filter(Boolean);
  if (workplace.length) {
    parts.push({ type: 'workplace', title: 'Where you work', text: workplace.join('\n') });
  }
  if (agent.target) {
    const text = targetText(ctx, agent.session, agent.target);
    parts.push(
      text
        ? { type: 'target', title: `Target ${agent.target}`, text }
        : missingPart('target', `Target ${agent.target}`),
    );
    parts.push(...targetPlanPart(ctx, agent));
  }
  parts.push(...referenceParts(ctx, agent));
  for (const attachment of agent.attachments ?? []) {
    if (attachment.type === 'deliverable') parts.push(deliverablePart(ctx, agent, attachment));
    if (attachment.type === 'for_main') parts.push(forMainPart(ctx, attachment.agent));
    if (attachment.type === 'findings') parts.push(findingsPart(ctx, attachment));
  }
  return {
    agentId: agent.id,
    name: agent.name,
    kind: agent.kind,
    context: agent.context,
    task: agent.task,
    mission: agent.mission,
    ...formerMissionOf(ctx, agent),
    ...presetPart(ctx, agent.id),
    ...contractOf(agent),
    ...loopOf(ctx, agent),
    ...placesOf(agent, host),
    ...reportOf(agent, host),
    ...planRules(agent, host),
    parts,
  };
}

function planRules(
  agent: Agent,
  host: BriefHost | undefined,
): Pick<Brief, 'briefWriting' | 'levels'> {
  if (!deliverablesOf(agent).includes('plan')) return {};
  return { briefWriting: BRIEF_WRITING_RULE, ...(host ? { levels: levelsRule(host.env) } : {}) };
}

function presetPart(ctx: Ctx, agentId: number): Pick<Brief, 'preset'> {
  const preset = PresetSnapshotSchema.safeParse(presetOf(ctx, agentId)).data;
  return preset?.text ? { preset: { name: preset.name, text: preset.text } } : {};
}

function formerMissionOf(ctx: Ctx, agent: Agent): Pick<Brief, 'missionOf'> {
  if (agent.context !== 'cold' || !agent.promotedFrom) return {};
  return promotionOf(ctx, agent.id)?.missionKept ? { missionOf: agent.promotedFrom } : {};
}

function loopOf(ctx: Ctx, agent: Agent): Pick<Brief, 'loop'> {
  const place =
    agent.workflowRun !== null && agent.stepIndex !== null
      ? { run: getRun(ctx, agent.workflowRun), index: agent.stepIndex }
      : stepPlaceOf(ctx, agent);
  return place?.run?.workflow.steps[place.index]?.loop ? { loop: { target: agent.target } } : {};
}

// A cold agent runs as its root's cold agent, whose definition holds the root's contract.
function contractOf(
  agent: Agent,
): Pick<Brief, 'contract' | 'replacesDefinition' | 'replacesEarlier'> {
  const kindDef = kindDefOf(agent);
  if (agent.context !== 'cold') return { contract: kindDef.contract || undefined };
  // A resumed conversation keeps the system prompt it was started with.
  if (agent.promotedFrom) {
    return { contract: kindDef.contract || undefined, replacesEarlier: true };
  }
  const own = kindDef.root ? builtInKind(kindDef.root)?.contract : undefined;
  if (!kindDef.contract || kindDef.contract === own) return {};
  return { contract: kindDef.contract, replacesDefinition: true };
}
