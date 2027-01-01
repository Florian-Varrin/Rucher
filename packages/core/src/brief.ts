import { kindDefOf, PresetSnapshotSchema, RucherError } from '@rucher/protocol';
import { exists, readStartBytes, stat } from '@rucher/system';
import { basename, isAbsolute } from 'node:path';
import { type Attachment, kindWord } from '@rucher/carnet';
import {
  type Agent,
  type AgentContext,
  agentAccess,
  getAgent,
  getAgentById,
  mainTargetRange,
  requireJob,
  type ProviderData,
  JOB_TARGET,
  agentTarget,
  promotionOf,
  presetOf,
  isVerify,
  listAgents,
  listJobSteps,
  formerStepAgents,
  listCommandsOnCode,
  stepOfAgent,
} from '@rucher/carnet';
import type { Ctx } from '@rucher/carnet';
import { type Finding, findingsOf } from '@rucher/carnet';
import { type Question, questionsOf } from '@rucher/carnet';
import { getReference, listReferences, stepPlaceOf } from '@rucher/carnet';
import { latestPlan, listPlanVersions, type PlanVersion } from '@rucher/carnet';
import { reviewTargetText } from './review-target.ts';
import { extractSection, keptReportPath, keptReports, readReport } from './report.ts';
import { builtInKind } from '@rucher/config';
import type { SpecRefLookup } from './specs.ts';
import {
  agentTag,
  ALREADY_RUN_TITLE,
  alreadyRunText,
  EARLIER_CHECKS_TITLE,
  earlierChecksText,
  baseCommitOf,
  BRIEF_WRITING_RULE,
  type PromotedReport,
  saidAnswer,
  type WritePlaces,
} from '@rucher/render';
import { deliverablesOf } from '@rucher/carnet';
import { promotedReport, writePlaces } from './notes.ts';
import type { Carnet } from './carnet.ts';
import { WORKSPACE_PROVIDER } from './domains.ts';
import { scratchRoots } from './guard.ts';
import { levelsRule } from './levels.ts';
import { type AgentTaskBrief, taskBriefOf } from './task-brief.ts';

export const FOR_MAIN_SECTIONS = ['for the main', 'pour le main'];
export const PLAN_SECTIONS = ['plan'];

export type BriefPartType =
  | 'workplace'
  | 'target'
  | 'reference'
  | 'deliverable'
  | 'for_main'
  | 'findings'
  | 'already_run'
  | 'earlier_checks';

// Reading a file costs a turn, dearer than a thousand pasted tokens; the total keeps a brief well under
// what a harness takes in one tool result.
export const PASTE_FILE_BYTES = 4096;
export const PASTE_TOTAL_BYTES = 16384;
// Above it, chosen lines are not cut out either.
const EXCERPT_FILE_BYTES = 1_000_000;

// Full reports and big or session-wide documents stay files the agent opens.
export interface BriefPart {
  type: BriefPartType;
  title: string;
  path?: string | undefined;
  bytes?: number | null | undefined;
  text?: string | undefined;
  missing?: boolean | undefined;
  // The chosen lines of a document.
  lines?: string | undefined;
  // The file ends before them.
  pastEnd?: boolean | undefined;
  // A piece of a spec, as `id` or `id#start of a title`.
  specRef?: string | undefined;
  // Why that piece is not given here.
  problem?: string | undefined;
  // The whole title of its section.
  heading?: string | undefined;
}

/** The pieces a brief's refs name, read before it is built. */
export type SpecRefs = ReadonlyMap<string, SpecRefLookup>;

export interface Brief {
  agentId: number;
  name: string;
  kind: string;
  context: AgentContext | null;
  task: string | null;
  // The goal.
  mission: string | null;
  why?: string | undefined;
  done?: string | undefined;
  // How one saw the former goal done, after a promotion that kept it.
  formerDone?: string | undefined;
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
  // Its work is the plan it wrote: its former mission is left out.
  fromPlan?: boolean | undefined;
  // The agent is a loop step of its job, looping with this target.
  loop?: { target: string | null } | undefined;
  parts: BriefPart[];
}

function decisionLines(questions: readonly Question[]): string[] {
  return questions.flatMap((question) => [
    `${question.n}. ${question.text}`,
    `   Recommended: ${question.recommendation}`,
    `   Answered: ${question.answer === null ? 'open' : saidAnswer(question)}`,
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

export function targetText(
  ctx: Ctx,
  session: string,
  target: string,
  written?: string,
  // The job's, when it has a destination.
  delivery?: { workspace: BriefHost['workspace'] | undefined; aim: ProviderData },
): string | undefined {
  if (target === JOB_TARGET) return written;
  const range = mainTargetRange(target);
  if (range && written) return written;
  if (range !== undefined) {
    if (delivery) return WORKSPACE_PROVIDER.aimTarget(delivery.workspace, delivery.aim, range);
    return range
      ? `target main, commits ${range}`
      : 'target main, the uncommitted changes of the main repo';
  }
  const agent = getAgent(ctx, session, target);
  if (!agent || (agent.status === 'closed' && agentAccess(agent) !== 'isolated')) return undefined;
  const from = agent.promotedFrom ? `, promoted from ${agent.promotedFrom}` : '';
  const lines = [`target ${target} (${kindWord(agent)}${from}, ${agent.status})`];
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
      lines.push(`  ${question.n}. ${question.text} → ${saidAnswer(question)}`);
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
  const named = agentTarget(reader.target);
  const source = named ? getAgent(ctx, reader.session, named) : undefined;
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

function findingsPart(
  ctx: Ctx,
  attachment: Extract<Attachment, { type: 'findings' }>,
  host: BriefHost | undefined,
): BriefPart {
  const review = getAgentById(ctx, attachment.review);
  if (!review) return missingPart('findings', `Findings of review ${attachment.review}`);
  const findings = findingsOf(ctx, review.id).filter((finding) => attachment.n.includes(finding.n));
  // Promoted to fix them, a review no longer targets what it reviewed.
  const reviewed = review.target ?? promotionOf(ctx, review.id)?.formerTarget;
  const target = reviewed
    ? targetText(
        ctx,
        review.session,
        reviewed,
        writtenTarget(host, review.id),
        deliveryOf(ctx, review, host),
      )
    : undefined;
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

// For an agent that takes a step a verify sent work back to, in place of a closed one.
function sentBackParts(ctx: Ctx, agent: Agent): BriefPart[] {
  if (agent.job === null) return [];
  const step = listJobSteps(ctx, agent.job).find((row) => row.agentId === agent.id)?.step.id;
  return listAgents(ctx, agent.session, { includeClosed: true })
    .filter((other) => other.job === agent.job && other.id !== agent.id && isVerify(other))
    .flatMap((verify) => {
      const findings = findingsOf(ctx, verify.id).filter(
        (one) => one.decision === 'sent' && one.deliveredAt && one.spawnName === step,
      );
      if (!findings.length) return [];
      const numbers = findings.map(({ n }) => n).join(', ');
      return [
        {
          type: 'findings' as const,
          title: `Findings ${numbers} of ${verify.name}`,
          path: verify.reportPath ?? undefined,
          text: ['Fix what the verify found:', ...findingLines(findings)].join('\n'),
        },
      ];
    });
}

function alreadyRunParts(ctx: Ctx, agent: Agent): BriefPart[] {
  const commands = [...new Set(WORKSPACE_PROVIDER.baseCodes(agent))]
    .flatMap((code) => listCommandsOnCode(ctx, code))
    // Without a return code it was stopped: neither passed nor failed.
    .flatMap(({ command, folder, exitCode, agent: id, agentName, endedAt }) => {
      if (exitCode === null || endedAt === null) return [];
      const ran = id === null ? undefined : getAgentById(ctx, id);
      const place = folder && ran ? WORKSPACE_PROVIDER.pathInSpace(ran, folder) : folder;
      return [{ command, folder: place, passed: exitCode === 0, agent: agentName, endedAt }];
    });
  if (!commands.length) return [];
  return [{ type: 'already_run', title: ALREADY_RUN_TITLE, text: alreadyRunText(commands) }];
}

// Of the latest of these verifies that found something, and only when that narrows the check: it
// sent work back and nothing of it is still unsettled.
function fixedSinceCheck(ctx: Ctx, checks: readonly Agent[]) {
  const last = checks
    .map(({ id, name }) => ({ agent: name, findings: findingsOf(ctx, id) }))
    .findLast((one) => one.findings.length);
  if (!last?.findings.some((one) => one.deliveredAt)) return undefined;
  const { agent, findings } = last;
  if (!findings.every(({ decision }) => decision === 'fixed' || decision === 'ignored')) {
    return undefined;
  }
  const fixed = findings.filter((one) => one.decision === 'fixed');
  return fixed.length ? { agent, findings: findingLines(fixed) } : undefined;
}

function earlierChecksParts(ctx: Ctx, agent: Agent): BriefPart[] {
  const { job, session } = agent;
  if (job === null) return [];
  const earlier = listAgents(ctx, session, { includeClosed: true })
    .filter((other) => other.job === job && other.id < agent.id && isVerify(other))
    .toSorted((a, b) => a.id - b.id);
  const reports = earlier.flatMap(({ name, reportPath }) =>
    reportPath && exists(reportPath) ? [{ agent: name, path: reportPath }] : [],
  );
  const step = stepOfAgent(ctx, agent.id)?.step.id;
  const former = new Set(step === undefined ? [] : formerStepAgents(ctx, session, job, step));
  const fixed = fixedSinceCheck(
    ctx,
    earlier.filter((other) => former.has(other.id)),
  );
  if (!reports.length && !fixed) return [];
  const text = earlierChecksText(reports, fixed);
  return [{ type: 'earlier_checks', title: EARLIER_CHECKS_TITLE, text }];
}

interface Excerpt {
  title: string;
  path: string;
  bytes: number | null;
  lines?: string | undefined;
  missing: boolean;
  // Asked for this agent, so worth carrying.
  attached: boolean;
}

// Their values are not for a brief: the agent opens such a file if its work needs it.
const SECRET_FILE = /^\.env|^id_|\.(env|pem|key)$/i;

// Only what reads as text is carried: markdown is taken in any encoding.
function utf8Text(path: string, bytes: number): string | undefined {
  const content = readStartBytes(path, bytes);
  if (content.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    return undefined;
  }
}

function pasted(
  { path, bytes, lines }: Excerpt,
  room: number,
): Pick<BriefPart, 'text' | 'pastEnd'> {
  const limit = lines ? EXCERPT_FILE_BYTES : Math.min(PASTE_FILE_BYTES, room);
  if (bytes === null || bytes > limit || SECRET_FILE.test(basename(path))) return {};
  const content = utf8Text(path, bytes);
  if (content === undefined) return {};
  let chosen = content;
  if (lines) {
    const all = content.replace(/\n$/, '').split('\n');
    const [from = 1, to = from] = lines.split('-').map(Number);
    if (from > all.length) return { pastEnd: true };
    chosen = all.slice(from - 1, to).join('\n');
  }
  const text = chosen.trimEnd();
  return text && Buffer.byteLength(text) <= room ? { text } : {};
}

function referencePart(excerpt: Excerpt, room: number): BriefPart {
  const { title, path, bytes, lines, missing, attached } = excerpt;
  return {
    type: 'reference',
    title,
    path,
    bytes,
    lines,
    missing: missing || undefined,
    ...(attached && !missing ? pasted(excerpt, room) : {}),
  };
}

function specPart(ref: string, lookup: SpecRefLookup, room: number): BriefPart {
  const type = 'reference';
  const titled = (revision: string | null) =>
    revision === null ? `Spec ${ref}` : `Spec ${ref} · revision ${revision}`;
  if (!lookup.piece) {
    const { given, ambiguous, absent } = lookup;
    const title = titled(given?.revision ?? null);
    if (given && absent) {
      const problem = 'gone since it was read';
      return { type, title: `${title} (gone since)`, specRef: ref, missing: true, problem };
    }
    if (ambiguous) {
      const [id] = ref.split('#');
      const problem = `several spec folders hold ${id}: read it with \`spec_read\` (ref \`${ref}\`), its \`folder\` one of ${ambiguous.join(', ')}`;
      return { type, title, specRef: ref, problem };
    }
    const [first = ''] = lookup.problem.split('\n');
    const problem = first.replace(/, which has:$/, '');
    return { type, title, specRef: ref, missing: true, problem };
  }
  const { revision, text, heading } = lookup.piece;
  const bytes = Buffer.byteLength(text);
  return {
    type,
    title: titled(revision),
    specRef: ref,
    bytes,
    ...(heading !== null && { heading }),
    ...(bytes <= Math.min(PASTE_FILE_BYTES, room) ? { text: text.trimEnd() } : {}),
  };
}

// A plan step names a document by its path, with `:10-40` for chosen lines; else it is kept as is.
function stepReference(ctx: Ctx, ref: string): Excerpt | BriefPart {
  const [, path = ref, lines] = /^(.*?)(?::(\d+(?:-\d+)?))?$/.exec(ref) ?? [];
  if (!isAbsolute(path)) return { type: 'reference', title: ref };
  const size = ctx.documents.size(path);
  return {
    title: (size === undefined ? null : ctx.documents.heading(path)) ?? 'Reference',
    path,
    bytes: size ?? null,
    lines,
    missing: size === undefined,
    attached: true,
  };
}

function referenceParts(
  ctx: Ctx,
  agent: Agent,
  task: AgentTaskBrief,
  specs: SpecRefs,
): BriefPart[] {
  const attached = (agent.attachments ?? []).flatMap((attachment) =>
    attachment.type === 'ref' ? [attachment] : [],
  );
  const ids = attached.map((attachment) => attachment.id);
  const wanted: (Excerpt | BriefPart | [string, SpecRefLookup])[] = listReferences(
    ctx,
    agent.session,
    { ids },
  )
    .filter((reference) => !reference.removedAt)
    .flatMap((reference) => {
      const named = attached.filter((attachment) => attachment.id === reference.id);
      // The whole document covers any lines of it.
      const chosen = named.some((attachment) => !attachment.lines)
        ? [undefined]
        : [...new Set(named.map((attachment) => attachment.lines))];
      return (named.length ? chosen : [undefined]).map((lines) => ({
        title: reference.title ?? 'Reference',
        path: reference.path,
        bytes: reference.bytes,
        lines,
        missing: reference.missing,
        attached: named.length > 0,
      }));
    });
  wanted.push(
    ...[...new Set(task.refs)].map((ref) => {
      const spec = specs.get(ref);
      return spec ? ([ref, spec] as [string, SpecRefLookup]) : stepReference(ctx, ref);
    }),
  );
  let room = PASTE_TOTAL_BYTES;
  const parts = wanted.map((item) => {
    if (!Array.isArray(item) && !('attached' in item)) return item;
    const part = Array.isArray(item) ? specPart(...item, room) : referencePart(item, room);
    room -= Buffer.byteLength(part.text ?? '');
    return part;
  });
  const unknown = ids.filter((id) => !getReference(ctx, id));
  return [...parts, ...unknown.map((id) => missingPart('reference', `Reference ${id}`))];
}

function placesOf(agent: Agent, host: BriefHost | undefined): Pick<Brief, 'notesPath' | 'writes'> {
  if (!host || agentAccess(agent) !== 'read-only') return {};
  const writes = writePlaces(host.workspace, agent, {
    temporaryRoots: scratchRoots(host.env, agent.harness),
    env: host.env,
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

function writtenTarget(host: BriefHost | undefined, agentId: number): string | undefined {
  return host?.workspace ? reviewTargetText(host.workspace, agentId) : undefined;
}

function deliveryOf(ctx: Ctx, agent: Agent, host: BriefHost | undefined) {
  const job = agent.job === null ? undefined : requireJob(ctx, agent.session, agent.job);
  return job?.destination ? { workspace: host?.workspace, aim: job.destination } : undefined;
}

export function buildBrief(
  ctx: Ctx,
  agentId: number,
  host?: BriefHost,
  specs: SpecRefs = new Map(),
): Brief {
  const agent = getAgentById(ctx, agentId);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent ${agentId}`);
  const parts: BriefPart[] = [];
  const workplace = [
    agent.isolatedSpace && `worktree: ${agent.isolatedSpace}`,
    baseCommitOf(agent) && `base: ${baseCommitOf(agent)}`,
    WORKSPACE_PROVIDER.atBase(agent) && 'the worktree is on its base commit: nothing to reset',
    agent.sandbox && `sandbox: ${agent.sandbox}`,
  ].filter(Boolean);
  const destination = deliveryOf(ctx, agent, host)?.aim;
  if (destination) {
    const { workspace } = host ?? {};
    workplace.push(WORKSPACE_PROVIDER.aimNote(workspace, destination, agent.isolatedSpace));
  }
  if (workplace.length) {
    parts.push({ type: 'workplace', title: 'Where you work', text: workplace.join('\n') });
  }
  if (agent.target) {
    const written = writtenTarget(host, agent.id);
    const delivery = deliveryOf(ctx, agent, host);
    const text = targetText(ctx, agent.session, agent.target, written, delivery);
    parts.push(
      text
        ? { type: 'target', title: `Target ${agent.target}`, text }
        : missingPart('target', `Target ${agent.target}`),
    );
    parts.push(...targetPlanPart(ctx, agent));
  }
  // Promoted from a review of the whole, it keeps what that one read.
  const read = agent.target ? undefined : promotionOf(ctx, agent.id)?.formerTarget;
  const former = read && !agentTarget(read) ? writtenTarget(host, agent.id) : undefined;
  if (former) parts.push({ type: 'target', title: 'What you reviewed', text: former });
  const task = taskBriefOf(ctx, agent);
  parts.push(...referenceParts(ctx, agent, task, specs));
  for (const attachment of agent.attachments ?? []) {
    if (attachment.type === 'deliverable') parts.push(deliverablePart(ctx, agent, attachment));
    if (attachment.type === 'for_main') parts.push(forMainPart(ctx, attachment.agent));
    if (attachment.type === 'findings') parts.push(findingsPart(ctx, attachment, host));
  }
  parts.push(...sentBackParts(ctx, agent));
  if (isVerify(agent)) {
    parts.push(...alreadyRunParts(ctx, agent), ...earlierChecksParts(ctx, agent));
  }
  return {
    agentId: agent.id,
    name: agent.name,
    kind: kindWord(agent),
    context: agent.context,
    task: agent.task,
    ...goalOf(ctx, agent, task),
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

// A step's goal, with what the agent's own mission adds to it.
export function withMission(goal: string, mission: string | null): string {
  return mission && mission !== goal ? `${goal}\n\n${mission}` : goal;
}

function goalOf(
  ctx: Ctx,
  agent: Agent,
  { goal, formerGoal, why, done, formerDone }: AgentTaskBrief,
): Pick<Brief, 'mission' | 'missionOf' | 'fromPlan' | 'why' | 'done' | 'formerDone'> {
  if (goal !== undefined) return { mission: withMission(goal, agent.mission), why, done };
  const asked = { mission: agent.mission, why, done, formerDone };
  const former = formerMissionOf(ctx, agent);
  // The plan is the implementer's work: its former goal is not handed on.
  if (formerGoal === undefined || former.fromPlan) return { ...asked, ...former };
  // A cold agent given a new mission has its new goal.
  const renewed = agent.context === 'cold' && !promotionOf(ctx, agent.id)?.missionKept;
  if (renewed || !agent.promotedFrom) return asked;
  return {
    ...asked,
    mission: withMission(formerGoal, agent.mission),
    missionOf: agent.promotedFrom,
  };
}

function formerMissionOf(ctx: Ctx, agent: Agent): Pick<Brief, 'missionOf' | 'fromPlan'> {
  if (!agent.promotedFrom) return {};
  const promotion = promotionOf(ctx, agent.id);
  // A new mission only replaces a cold agent's.
  const kept = agent.context !== 'cold' || promotion?.missionKept;
  if (promotion?.fromPlan && kept && kindDefOf(agent).access.includes('isolated')) {
    return { missionOf: agent.promotedFrom, fromPlan: true };
  }
  return agent.context === 'cold' && kept ? { missionOf: agent.promotedFrom } : {};
}

function loopOf(ctx: Ctx, agent: Agent): Pick<Brief, 'loop'> {
  const place = stepPlaceOf(ctx, agent);
  return place?.run.steps[place.index]?.loop ? { loop: { target: agent.target } } : {};
}

// A cold agent runs as its root's cold agent, whose definition holds the root's contract.
function contractOf(
  agent: Agent,
): Pick<Brief, 'contract' | 'replacesDefinition' | 'replacesEarlier'> {
  if (agent.role === 'orchestrator') return {};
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
