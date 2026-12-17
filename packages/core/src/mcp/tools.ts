import type { Deliver, DeliverLevel, DeliverTarget, Mode } from '@rucher/protocol';
import * as z from 'zod/v4';
import type { Carnet } from '../carnet.ts';
import { PROMOTE_KIND_REQUIRED } from '@rucher/carnet';
import { HARNESSES } from '@rucher/config';
import { EVENT_TYPES } from '@rucher/carnet';
import { attachmentInput, deliverable, recommendedThen } from '@rucher/carnet';
import { DISCUSS } from '@rucher/carnet';
import { FINDING_DECISIONS, FINDING_SEVERITIES } from '@rucher/carnet';
import {
  answerQuestionsText,
  createAgentText,
  decideText,
  findingsText,
  nextAgent,
  openQuestionsText,
} from '../kinds.ts';
import {
  injectText,
  promoteResultText,
  renderReportSummary,
  sandboxRemovedSuffix,
} from '@rucher/render';
import { MAX_ALTERNATIVES } from '@rucher/carnet';
import { referenceLine } from '@rucher/render';
import { renderBrief } from './brief.ts';
import { interfaceById } from '../harnesses/registry.ts';
import { memoryHalfLife, type Note, NOTE_KINDS } from '@rucher/carnet';
import { formatEventLine, resumeContext, sessionLabel } from '../resume.ts';
import { type AgentStatus, OPEN_AGENT_STATUSES, USER_ACTION_STATUSES } from '@rucher/carnet';
import { EMOJI } from '@rucher/render';
import { renderAgentLine, renderAgentListLine, renderTableLine } from '@rucher/render';
import { AGENT_STEPS, stepAgent } from '../steps.ts';

export interface ToolOutput {
  text: string;
}

export type ToolAccess = 'read' | 'write';

export const INTERACTIVE_ONLY: readonly Mode[] = ['interactive'];

export function toolsFor(mode: Mode): ToolDefinition[] {
  return TOOLS.filter((tool) => !tool.modes || tool.modes.includes(mode));
}
export type ToolCaller = 'main' | 'agent' | 'any';

export interface ToolDefinition<Schema extends z.ZodObject = z.ZodObject> {
  name: string;
  // A read never writes: no session row, no touch, no status line refresh.
  access: ToolAccess;
  // Who may call it when the process is bound to an agent; main tools are refused there.
  caller: ToolCaller;
  // The modes that expose it; both when omitted. A tool that drives the harness's own subagents
  // is interactive only: the server does not run them.
  modes?: readonly Mode[];
  description: string;
  schema: Schema;
  run: (
    carnet: Carnet,
    sessionId: string,
    args: z.infer<Schema>,
    currentId?: () => string | undefined,
  ) => ToolOutput;
}

function defineTool<Schema extends z.ZodObject>(
  definition: ToolDefinition<Schema>,
): ToolDefinition<Schema> {
  return definition;
}

const session = z
  .string()
  .optional()
  .describe('Another session to read (name or id prefix); omit for this one');

const agentName = z.string().min(1).describe('Short agent name, no paths');

// Only when the human names how far the code goes, else the kind and the config decide. A level
// alone lands on main; own keeps the agent's branch.
const DELIVER_CHOICES = ['worktree', 'apply', 'commit', 'commit own', 'pr own'] as const;

const deliver = z.enum(DELIVER_CHOICES).optional();

function deliverInput(choice: (typeof DELIVER_CHOICES)[number] | undefined): Deliver | undefined {
  if (!choice) return undefined;
  const [level, target = 'main'] = choice.split(' ') as [DeliverLevel, DeliverTarget?];
  return { level, target };
}

const agentStart = defineTool({
  name: 'agent_start',
  access: 'write',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    'Main only. Register an agent before launching it in a later message; returns its report destination and the exact launch.',
  schema: z.object({
    name: agentName.describe('Short task name, no path, no kind word; kept on promotion'),
    task: z.string().min(1).describe('One-line task given to the fork'),
    kind: z
      .string()
      .min(1)
      .optional()
      .describe('A kind (research, plan, implement, review, free…) or a workflow'),
    from: z.string().min(1).optional().describe('--from: workflow step to start at'),
    workflow_run: z.number().int().min(1).optional().describe('Next step of this run'),
    target: z.string().optional().describe('Kinds with a target: agent name or main[:<range>]'),
    base_commit: z.string().optional().describe('Commit the fork starts from'),
    worktree: z
      .union([z.string().min(1), z.literal(false)])
      .optional()
      .describe('Worktree kinds: path, or false'),
    sandbox: z
      .string()
      .optional()
      .describe('Read-only kinds: writable folder under sandboxes/, removed at close'),
    cold: z.boolean().optional().describe('--cold; the default comes from the kind'),
    fork: z.boolean().optional().describe('--fork'),
    model: z.string().min(1).optional().describe('Cold agents only: --model override'),
    harness: z.enum(HARNESSES).optional().describe('Cold agents only: --harness override'),
    mission: z
      .string()
      .optional()
      .describe(
        'A few lines: goal, what was settled, what to return. Required when cold; sources go in attachments',
      ),
    attachments: z
      .array(attachmentInput)
      .optional()
      .describe(
        'By reference, read with agent_brief: doc {path}, ref {id}, deliverable {agent, section}, for_main {agent}, notes {ids|query}; after triage, findings {review, n: [..]} spawned for this name',
      ),
    deliver,
  }),
  run: (carnet, sessionId, args) => ({
    text: createAgentText(
      carnet,
      sessionId,
      carnet.agents.create(sessionId, {
        name: args.name,
        task: args.task,
        kind: args.kind,
        from: args.from,
        workflowRun: args.workflow_run,
        target: args.target,
        baseCommit: args.base_commit,
        worktree: args.worktree,
        sandbox: args.sandbox,
        cold: args.cold,
        fork: args.fork,
        model: args.model,
        harness: args.harness,
        mission: args.mission,
        attachments: args.attachments,
        deliver: deliverInput(args.deliver),
      }),
    ),
  }),
});

const agentUpdate = defineTool({
  name: 'agent_update',
  access: 'write',
  caller: 'any',
  description:
    "Set an agent's status and note. Forks: running at progress. Main: only moves agent_step lacks, and blocked_on.",
  schema: z.object({
    name: agentName,
    status: z.enum(OPEN_AGENT_STATUSES).describe('Next action; running while the fork works'),
    note: z.string().optional().describe('Under 60 characters, no paths, no backticks'),
    report_path: z.string().optional().describe('New absolute path of the report, when it moved'),
    blocked_on: z
      .string()
      .nullable()
      .optional()
      .describe('Open agent it waits on until that one closes; null clears'),
  }),
  run: (carnet, sessionId, args) => {
    const agent = carnet.agents.update(sessionId, args.name, {
      status: args.status,
      note: args.note,
      reportPath: args.report_path,
      blockedOn: args.blocked_on,
    });
    const text = renderAgentLine(
      carnet.status.agent(agent),
      0,
      agent.blockedOn ? `→ ${agent.blockedOn}` : null,
    );
    return { text };
  },
});

const questionInput = z.object({
  text: z.string().min(1),
  context: z.string().optional().describe('One short line'),
  recommendation: z.string().min(1),
  alternatives: z
    .array(z.string().min(1))
    .max(MAX_ALTERNATIVES)
    .optional()
    .describe(`At most ${MAX_ALTERNATIVES}; list more in the text`),
});

const findingInput = z.object({
  severity: z.enum(FINDING_SEVERITIES),
  location: z.string().optional().describe('file:line'),
  text: z.string().min(1),
  fix: z.string().optional().describe('Proposed fix, short'),
  route: z.string().min(1).optional().describe("send back, in main, or a new agent's kind"),
});

const DONE_WORDS: Partial<Record<AgentStatus, string>> = {
  answer: 'needs answers',
  review: 'ready for review',
  apply: 'ready to apply',
};

function doneOutcome(name: string, status: AgentStatus): string {
  if (status === 'closed') return `${name} closed`;
  return `${EMOJI[status]} ${name} ${DONE_WORDS[status] ?? status}`;
}

const agentDone = defineTool({
  name: 'agent_done',
  access: 'write',
  caller: 'agent',
  description:
    'Forks: your last tool action, then a one-line reply without results. Copies the report, adds questions or findings to it.',
  schema: z.object({
    name: agentName,
    report_path: z.string().min(1).describe('Absolute path of the markdown report'),
    questions: z
      .array(questionInput)
      .optional()
      .describe('Choices for the human, each with a recommendation'),
    findings: z.array(findingInput).optional(),
    has_questions: z.boolean().optional().describe('Only when the report asks outside questions'),
    produced: z.array(deliverable).optional().describe('Declared kinds: what you hand in'),
    recommended_then: recommendedThen.optional(),
  }),
  run: (carnet, sessionId, args) => {
    const { agent, ignored } = carnet.agents.finishWith(sessionId, args.name, {
      reportPath: args.report_path,
      questions: args.questions,
      findings: args.findings,
      hasQuestions: args.has_questions,
      produced: args.produced,
      recommendedThen: args.recommended_then,
    });
    const outcome = doneOutcome(agent.name, agent.pendingStatus ?? agent.status);
    const text =
      agent.status === 'running'
        ? `${outcome} once you stop; reply now with one line that carries no results`
        : outcome;
    return { text: ignored ? `${text}\n${ignored}` : text };
  },
});

const agentDrop = defineTool({
  name: 'agent_drop',
  access: 'write',
  caller: 'main',
  description: 'Main only. Close an agent whose work is committed or abandoned.',
  schema: z.object({
    name: agentName,
    reason: z.string().optional().describe('Why it is closed, for the journal'),
  }),
  run: (carnet, sessionId, args) => {
    const agent = carnet.agents.drop(sessionId, args.name, args.reason);
    return { text: `${agent.name} closed${sandboxRemovedSuffix(agent.sandboxRemoved)}` };
  },
});

const agentList = defineTool({
  name: 'agent_list',
  access: 'read',
  caller: 'any',
  description: 'Open agents: kind, status, next action, note, report.',
  schema: z.object({
    kind: z.string().min(1).optional().describe('Only agents of this kind'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const [view] = carnet.status.view({ session: sessionId, kind: args.kind }).sessions;
    const lines = (view?.agents ?? []).map(renderAgentListLine);
    return { text: lines.length ? lines.join('\n') : 'no open agents' };
  },
});

const agentQuestions = defineTool({
  name: 'agent_questions',
  access: 'read',
  caller: 'main',
  description: "Main only. An agent's open questions with recommendations and alternatives.",
  schema: z.object({ name: agentName, session }),
  run: (carnet, sessionId, args) => ({
    text: openQuestionsText(carnet, sessionId, args.name),
  }),
});

const agentAnswer = defineTool({
  name: 'agent_answer',
  access: 'write',
  caller: 'main',
  description:
    "Main only. Record the human's answers; the last one moves the agent on; discuss keeps one open.",
  schema: z.object({
    name: agentName,
    answers: z.array(z.object({ n: z.number().int().min(1), answer: z.string().min(1) })).min(1),
  }),
  run: (carnet, sessionId, args) => ({
    text: answerQuestionsText(carnet, sessionId, args.name, args.answers),
  }),
});

const agentInject = defineTool({
  name: 'agent_inject',
  access: 'write',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    "Main only, when asked. A report section for your context ('For the main', a plan's outline); the agent stays open.",
  schema: z.object({
    name: agentName,
    section: z.string().optional().describe('Heading to extract instead of the default'),
    full: z.boolean().optional().describe('The whole report, only when the human asks'),
    echo: z.boolean().optional().describe('false: confirm only, agent_report showed it'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: injectText(
      carnet.agents.inject(sessionId, args.name, { section: args.section, full: args.full }),
      args.echo,
    ),
  }),
});

const agentReport = defineTool({
  name: 'agent_report',
  access: 'read',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    "Main only, on /rucher:next: summary of an agent's report (named, else first waiting), then the steps of its next action. Show the summary as is, follow the steps.",
  schema: z.object({
    name: z.string().min(1).optional().describe('Name or its start; omit for the first waiting'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const name = nextAgent(carnet, sessionId, args.name);
    if (!name) return { text: 'Nothing waiting on you.' };
    return { text: renderReportSummary(carnet.agents.summary(sessionId, name)) };
  },
});

const agentPromote = defineTool({
  name: 'agent_promote',
  access: 'write',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    'Main only, when asked. Continue an agent as a kind its then promotes to: send the fork the message line it returns, or relaunch it cold.',
  schema: z.object({
    name: agentName,
    kind: z
      .string({ error: PROMOTE_KIND_REQUIRED })
      .min(1, { error: PROMOTE_KIND_REQUIRED })
      .describe('A kind its then names'),
    worktree: z.union([z.string().min(1), z.literal(false)]).optional(),
    base_commit: z.string().optional().describe('Worktree base commit'),
    cold: z.boolean().optional().describe('--cold: relaunch with the kept report attached'),
    fork: z.boolean().optional().describe('--fork'),
    mission: z.string().optional().describe('Required when it continues cold'),
    target: z.string().optional(),
    deliver,
  }),
  run: (carnet, sessionId, args) => ({
    text: promoteResultText(
      carnet.agents.promoteWith(sessionId, args.name, {
        kind: args.kind,
        worktree: args.worktree,
        baseCommit: args.base_commit,
        cold: args.cold,
        fork: args.fork,
        mission: args.mission,
        target: args.target,
        deliver: deliverInput(args.deliver),
      }),
    ),
  }),
});

const reviewFindings = defineTool({
  name: 'review_findings',
  access: 'read',
  caller: 'main',
  description:
    "Main only. A review's open findings with routes (the reviewer's when given): to decide (deferred last), then to route; the last line names the next pass.",
  schema: z.object({
    name: agentName,
    all: z.boolean().optional().describe('Also the findings already decided'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: findingsText(carnet, sessionId, args.name, args.all !== true),
  }),
});

const reviewDecide = defineTool({
  name: 'review_decide',
  access: 'write',
  caller: 'main',
  description:
    'Main only. Record decisions on findings. Pass 1: fix, deferred (review stays open) or ignored (reason required). Pass 2: sent, fixed (in main), spawned (agent name and kind) or ignored. discuss keeps it open. Closes the review once no finding is open; an override leaving one open reopens it.',
  schema: z.object({
    name: agentName,
    decisions: z
      .array(
        z.object({
          n: z.number().int().min(1),
          decision: z.enum([...FINDING_DECISIONS, DISCUSS]),
          reason: z.string().optional(),
          agent: z
            .string()
            .min(1)
            .optional()
            .describe('Spawned only: the name of the agent planned for it'),
          kind: z.string().min(1).optional().describe('Spawned only: its kind'),
        }),
      )
      .min(1),
    override: z
      .boolean()
      .optional()
      .describe('Only to correct a mistake: re-decide findings already decided'),
  }),
  run: (carnet, sessionId, args) => ({
    text: decideText(carnet, sessionId, args.name, args.decisions, args.override === true),
  }),
});

const agentBrief = defineTool({
  name: 'agent_brief',
  access: 'write',
  caller: 'agent',
  description:
    "Your brief, read first when your prompt says so: mission, a fork's contract, documents to open, what the main attached.",
  schema: z.object({ name: agentName }),
  run: (carnet, sessionId, args) => ({ text: renderBrief(carnet.brief(sessionId, args.name)) }),
});

const refList = defineTool({
  name: 'ref_list',
  access: 'read',
  caller: 'any',
  description:
    'Reference documents of the session or one agent: title, path, size; read them by path.',
  schema: z.object({
    name: agentName.optional().describe('An agent: also its own documents'),
  }),
  run: (carnet, sessionId, args) => {
    const references = carnet.references.list(sessionId, { agent: args.name });
    return {
      text: references.length ? references.map(referenceLine).join('\n') : 'No reference documents',
    };
  },
});

const queueReorder = defineTool({
  name: 'queue_reorder',
  access: 'write',
  caller: 'main',
  description:
    'Main only, when asked. Pin agents first in Waiting on you, each until its status changes.',
  schema: z.object({
    names: z.array(agentName).min(1).describe('Agent names in handling order'),
  }),
  run: (carnet, sessionId, args) => {
    carnet.agents.reorderQueue(sessionId, args.names);
    const view = carnet.status.session(carnet.sessions.require(sessionId));
    const order = view.waiting.map((agent) => agent.name).join(', ');
    return {
      text: order ? `Waiting order: ${order}` : 'nothing waiting',
    };
  },
});

const tableSet = defineTool({
  name: 'table_set',
  access: 'write',
  caller: 'main',
  description:
    'Main only. Set the Main line: what you handle, and the next human action once the turn ends.',
  schema: z.object({
    text: z.string().min(1).describe('Under 60 characters, no paths, no backticks'),
    status: z.enum(USER_ACTION_STATUSES).optional().describe('Default discussing'),
  }),
  run: (carnet, sessionId, args) => {
    const item = carnet.table.set(sessionId, { text: args.text, status: args.status });
    return { text: renderTableLine(item) };
  },
});

const agentStep = defineTool({
  name: 'agent_step',
  access: 'write',
  caller: 'main',
  modes: INTERACTIVE_ONLY,
  description:
    "Main only. One call per step of a fork's work: answered → apply or review, applying, applied → test, tested, committed (commit required) → closed (apply for a PR), pushed, pr (link: PR URL) → closed, dropped (note = reason) → closed.",
  schema: z.object({
    name: agentName,
    step: z.enum(AGENT_STEPS),
    commit: z.string().optional().describe('Commit sha'),
    link: z.string().optional(),
    note: z.string().optional().describe('Journal note; the reason for dropped'),
    next: z.enum(OPEN_AGENT_STATUSES).optional().describe('Next status override, e.g. running'),
  }),
  run: (carnet, sessionId, args) => ({ text: stepAgent(carnet, sessionId, args) }),
});

const tableClear = defineTool({
  name: 'table_clear',
  access: 'write',
  caller: 'main',
  description: 'Main only. Empty the Main line.',
  schema: z.object({}),
  run: (carnet, sessionId) => {
    carnet.table.clear(sessionId);
    return { text: 'Main line cleared' };
  },
});

const logEvent = defineTool({
  name: 'log_event',
  access: 'write',
  caller: 'any',
  description: 'Journal event outside the agent tools, which log their own.',
  schema: z.object({
    type: z.enum(EVENT_TYPES),
    agent: z.string().optional().describe('Agent concerned'),
    commit: z.string().optional().describe('Commit sha'),
    link: z.string().optional().describe('Report path or URL'),
    note: z.string().optional(),
  }),
  run: (carnet, sessionId, args) => {
    const event = carnet.events.log(sessionId, {
      type: args.type,
      agent: args.agent,
      commit: args.commit,
      link: args.link,
      note: args.note,
    });
    const parts = ['logged', event.type, event.agent, event.commit].filter(Boolean);
    return { text: parts.join(' ') };
  },
});

const sessionName = z.string().trim().min(1).describe('Short session name, used by rucher resume');

const sessionNew = defineTool({
  name: 'session_new',
  access: 'write',
  caller: 'main',
  description:
    'When the human names the session: makes it active and resumable with rucher resume <name>.',
  schema: z.object({
    name: sessionName,
    purpose: z.string().optional().describe('One line: what this session is for'),
  }),
  run: (carnet, sessionId, args) => {
    const named = carnet.sessions.name(sessionId, args.name, args.purpose);
    return {
      text: [
        `Session named ${named.name}.`,
        interfaceById(named.interface).launch?.renameInstruction(named.name ?? args.name),
      ]
        .filter(Boolean)
        .join(' '),
    };
  },
});

const sessionList = defineTool({
  name: 'session_list',
  access: 'read',
  caller: 'any',
  description: "The workspace's sessions, latest first; temp and archived on request.",
  schema: z.object({
    include_temp: z.boolean().optional(),
    include_archived: z.boolean().optional(),
  }),
  run: (carnet, sessionId, args) => {
    const sessions = carnet.sessions.list({
      includeTemp: args.include_temp,
      includeArchived: args.include_archived,
    });
    const lines = sessions.map((listed) => {
      const current = listed.id === sessionId ? ' (current)' : '';
      return `${sessionLabel(listed)} [${listed.kind}, ${listed.status}]${current}`;
    });
    return { text: lines.length ? lines.join('\n') : 'no sessions' };
  },
});

const sessionDrop = defineTool({
  name: 'session_drop',
  access: 'write',
  caller: 'main',
  description: 'Main only, when asked. Archive a session and close its open agents.',
  schema: z.object({
    name: z.string().trim().min(1).describe('Session name, id or id prefix'),
  }),
  run: (carnet, _sessionId, args) => {
    const dropped = carnet.sessions.drop(carnet.sessions.find(args.name).id);
    return { text: `Session ${sessionLabel(dropped)} archived` };
  },
});

const sessionResumeInfo = defineTool({
  name: 'session_resume_info',
  access: 'read',
  caller: 'main',
  description:
    'Full state of a session (this one by default): status view, last events, resume command.',
  schema: z.object({
    name: z.string().trim().min(1).optional().describe('Session name, id or id prefix'),
  }),
  run: (carnet, sessionId, args) => {
    const target = args.name ? carnet.sessions.find(args.name) : carnet.sessions.require(sessionId);
    const resume = `rucher resume ${target.name ?? target.id} --ws ${target.workspace}`;
    return {
      text: `${resumeContext(carnet, target)}\n\nResume with: ${resume}`,
    };
  },
});

const logRead = defineTool({
  name: 'log_read',
  access: 'read',
  caller: 'any',
  description: 'Last journal events, oldest first.',
  schema: z.object({
    limit: z.number().int().min(1).max(200).optional().describe('Number of events, default 20'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const events = carnet.events.read(sessionId, args.limit ?? 20);
    return {
      text: events.length ? events.map(formatEventLine).join('\n') : 'no events yet',
    };
  },
});

const noteId = z.number().int().positive().describe('Note id (#14 is 14)');

export function noteLine(note: Note): string {
  const repos = note.repos.length ? ` [${note.repos.join(', ')}]` : '';
  return `#${note.id} ${note.kind}${repos} ${note.text}`;
}

const noteAdd = defineTool({
  name: 'note_add',
  access: 'write',
  caller: 'main',
  description:
    "Main only, end of a step: what no repo's instructions hold. Similar notes in the result: drop or replace rather than pile up.",
  schema: z.object({
    kind: z.enum(NOTE_KINDS),
    text: z
      .string()
      .min(1)
      .describe('One claim with its reason, under 200 characters, no markdown'),
    repos: z.array(z.string().min(1)).optional().describe('Omit for a general note'),
    agent: z.string().optional().describe('Fork the note comes from'),
  }),
  run: (carnet, sessionId, args) => {
    const { note, similar } = carnet.notes.add({
      kind: args.kind,
      text: args.text,
      repos: args.repos,
      agent: args.agent,
      session: sessionId,
    });
    const warning = similar.length
      ? `\nSimilar active notes, possible duplicate:\n${similar.map(noteLine).join('\n')}`
      : '';
    return { text: `added ${noteLine(note)}${warning}` };
  },
});

const noteList = defineTool({
  name: 'note_list',
  access: 'read',
  caller: 'any',
  description: "Active notes, dead ends first. Check before an approach; repo for a repo's notes.",
  schema: z.object({
    kind: z.enum(NOTE_KINDS).optional(),
    repo: z.string().optional().describe('Notes of this repo'),
    general: z.boolean().optional().describe('Only notes without repo'),
    query: z.string().optional().describe('Substring of the text'),
    include_dropped: z.boolean().optional(),
  }),
  run: (carnet, _sessionId, args) => {
    const notes = carnet.notes.list({
      kind: args.kind,
      repo: args.repo,
      general: args.general,
      query: args.query,
      includeDropped: args.include_dropped,
      halfLifeDays: memoryHalfLife(process.env['RUCHER_MEMORY_HALF_LIFE_DAYS']),
    });
    const lines = notes.map(
      (note) => `${noteLine(note)}${note.droppedAt ? ` (dropped: ${note.droppedReason})` : ''}`,
    );
    return { text: lines.length ? lines.join('\n') : 'no notes' };
  },
});

const noteDrop = defineTool({
  name: 'note_drop',
  access: 'write',
  caller: 'main',
  description: 'Main only. Close a wrong or outdated note.',
  schema: z.object({
    id: noteId,
    reason: z.string().min(1).describe('Why the note is no longer true'),
    replaced_by: z.number().int().positive().optional().describe('Id of the note replacing it'),
  }),
  run: (carnet, sessionId, args) => {
    const note = carnet.notes.drop(args.id, {
      reason: args.reason,
      replacedBy: args.replaced_by,
      session: sessionId,
    });
    const replaced = note.replacedBy ? `, replaced by #${note.replacedBy}` : '';
    return { text: `dropped #${note.id}${replaced}` };
  },
});

const noteCite = defineTool({
  name: 'note_cite',
  access: 'write',
  caller: 'any',
  description:
    'Cite a note that changed what you did, not one you only read: citations rank notes.',
  schema: z.object({
    id: noteId,
    why: z.string().min(1).describe('What the note changed, short'),
    agent: z.string().optional().describe('Fork citing it, when not the main agent'),
  }),
  run: (carnet, sessionId, args) => {
    const citation = carnet.notes.cite(args.id, {
      why: args.why,
      agent: args.agent,
      session: sessionId,
    });
    return { text: `cited #${citation.note}: ${citation.why}` };
  },
});

export const TOOLS: readonly ToolDefinition[] = [
  agentStart,
  agentUpdate,
  agentDone,
  agentDrop,
  agentStep,
  agentList,
  agentQuestions,
  agentAnswer,
  agentInject,
  agentReport,
  agentPromote,
  reviewFindings,
  reviewDecide,
  agentBrief,
  refList,
  queueReorder,
  tableSet,
  tableClear,
  logEvent,
  logRead,
  sessionNew,
  sessionList,
  sessionDrop,
  sessionResumeInfo,
  noteAdd,
  noteList,
  noteDrop,
  noteCite,
] as readonly ToolDefinition[];
