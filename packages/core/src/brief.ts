import { kindDefOf, RucherError } from '@rucher/protocol';
import { existsSync, statSync } from 'node:fs';
import type { Attachment } from '@rucher/carnet';
import {
  type Agent,
  type AgentContext,
  agentAccess,
  getAgent,
  getAgentById,
  mainTargetRange,
} from '@rucher/carnet';
import type { Ctx } from '@rucher/carnet';
import { type Finding, findingsOf } from '@rucher/carnet';
import { memoryPart, startNotes } from './memory.ts';
import { compareNotes, DEFAULT_HALF_LIFE_DAYS, listNotes, type WeightedNote } from '@rucher/carnet';
import { type Question, questionsOf } from '@rucher/carnet';
import { getReference, listReferences } from '@rucher/carnet';
import { extractSection, keptReportPath, keptReports, readReport } from './report.ts';
import { builtInKind } from '@rucher/config';
import { agentTag } from '@rucher/render';
import { deliverablesOf } from '@rucher/carnet';
import { getSession } from '@rucher/carnet';

export const FOR_MAIN_SECTIONS = ['for the main', 'pour le main'];
export const PLAN_SECTIONS = ['plan'];

export type BriefPartType =
  | 'workplace'
  | 'target'
  | 'reference'
  | 'deliverable'
  | 'for_main'
  | 'findings'
  | 'notes';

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
  contract?: string | undefined;
  // A cold agent's own contract, when its definition holds another one.
  replacesDefinition?: boolean | undefined;
  parts: BriefPart[];
}

export interface BriefOptions {
  maxCharacters?: number | undefined;
  halfLifeDays?: number | undefined;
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
  const plan = extractSection(report, PLAN_SECTIONS);
  if (plan === undefined) return undefined;
  const understanding = extractSection(report, ['understanding']);
  const lines = [`# ${title}: the plan as answered`];
  if (understanding !== undefined) lines.push('', '## Understanding', '', understanding);
  lines.push('', '## Plan', '', plan);
  if (questions.length > 0) lines.push('', '## Decisions', '', ...decisionLines(questions));
  return lines.join('\n');
}

function fileBytes(path: string): number | null {
  return existsSync(path) ? statSync(path).size : null;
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
  if (!agent || agentAccess(agent) !== 'worktree') return undefined;
  const from = agent.promotedFrom ? `, promoted from ${agent.promotedFrom}` : '';
  const lines = [`target ${target} (${agent.kind}${from}, ${agent.status})`];
  if (agent.task) lines.push(`task: ${agent.task}`);
  if (agent.reportPath) lines.push(`report: ${agent.reportPath}`);
  if (agent.worktree) lines.push(`worktree: ${agent.worktree}`);
  if (agent.baseCommit) lines.push(`base: ${agent.baseCommit}`);
  for (const kept of agent.reportPath ? keptReports(agent.reportPath) : []) {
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

function planPart(ctx: Ctx, source: Agent): BriefPart {
  const title = `Plan of ${source.name}`;
  // Promoted from its plan, an agent keeps it beside the report its new kind overwrites.
  const kept =
    source.reportPath && source.promotedFrom && !deliverablesOf(source).includes('plan')
      ? keptReportPath(source.reportPath, source.promotedFrom)
      : null;
  const path = kept && existsSync(kept) ? kept : source.reportPath;
  const report = readReport(path);
  const text =
    report &&
    planAsAnswered(`${source.name} ${agentTag(source)}`, report, questionsOf(ctx, source.id));
  return text && path
    ? { type: 'deliverable', title, path, text }
    : missingPart('deliverable', title);
}

function deliverablePart(
  ctx: Ctx,
  attachment: Extract<Attachment, { type: 'deliverable' }>,
): BriefPart {
  const source = getAgentById(ctx, attachment.agent);
  if (!source) return missingPart('deliverable', `Agent ${attachment.agent}`);
  if (attachment.section === 'plan') return planPart(ctx, source);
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
  const target = review.target ? targetText(ctx, review.session, review.target) : undefined;
  const lines = [`From review ${review.name} of ${review.target ?? 'its target'}.`];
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

function attachedNotes(
  ctx: Ctx,
  attachment: Extract<Attachment, { type: 'notes' }>,
  halfLifeDays: number,
): { notes: WeightedNote[]; missing: number[] } {
  const all = listNotes(ctx, { halfLifeDays, query: attachment.query });
  if (!attachment.ids) return { notes: all, missing: [] };
  const notes = all.filter((note) => attachment.ids?.includes(note.id));
  const found = new Set(notes.map((note) => note.id));
  return { notes, missing: attachment.ids.filter((id) => !found.has(id)) };
}

function notesPart(ctx: Ctx, agent: Agent, options: BriefOptions): BriefPart[] {
  const halfLifeDays = options.halfLifeDays ?? DEFAULT_HALF_LIFE_DAYS;
  const byId = new Map<number, WeightedNote>();
  const add = (notes: WeightedNote[]) => notes.forEach((note) => byId.set(note.id, note));
  const missing: number[] = [];
  for (const attachment of agent.attachments ?? []) {
    if (attachment.type !== 'notes') continue;
    const attached = attachedNotes(ctx, attachment, halfLifeDays);
    add(attached.notes);
    missing.push(...attached.missing);
  }
  const session = getSession(ctx, agent.session);
  const cold = agent.context === 'cold' && session;
  if (cold) add(startNotes(ctx, session.repo, halfLifeDays));
  const notes = [...byId.values()].sort(compareNotes);
  const parts: BriefPart[] = [];
  const text =
    cold || notes.length
      ? memoryPart(ctx, 'Workspace notes', notes, options.maxCharacters)
      : undefined;
  if (text) parts.push({ type: 'notes', title: 'Workspace notes', text });
  for (const id of new Set(missing)) parts.push(missingPart('notes', `Note #${id}`));
  return parts;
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

export function buildBrief(ctx: Ctx, agentId: number, options: BriefOptions = {}): Brief {
  const agent = getAgentById(ctx, agentId);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent ${agentId}`);
  const parts: BriefPart[] = [];
  const workplace = [
    agent.worktree && `worktree: ${agent.worktree}`,
    agent.baseCommit && `base: ${agent.baseCommit}`,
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
  }
  parts.push(...referenceParts(ctx, agent));
  for (const attachment of agent.attachments ?? []) {
    if (attachment.type === 'deliverable') parts.push(deliverablePart(ctx, attachment));
    if (attachment.type === 'for_main') parts.push(forMainPart(ctx, attachment.agent));
    if (attachment.type === 'findings') parts.push(findingsPart(ctx, attachment));
  }
  parts.push(...notesPart(ctx, agent, options));
  return {
    agentId: agent.id,
    name: agent.name,
    kind: agent.kind,
    context: agent.context,
    task: agent.task,
    mission: agent.mission,
    ...contractOf(agent),
    parts,
  };
}

// A cold agent runs as its root's cold agent, whose definition holds the root's contract.
function contractOf(agent: Agent): Pick<Brief, 'contract' | 'replacesDefinition'> {
  const kindDef = kindDefOf(agent);
  if (agent.context !== 'cold') return { contract: kindDef.contract || undefined };
  const own = kindDef.root ? builtInKind(kindDef.root)?.contract : undefined;
  if (!kindDef.contract || kindDef.contract === own) return {};
  return { contract: kindDef.contract, replacesDefinition: true };
}
