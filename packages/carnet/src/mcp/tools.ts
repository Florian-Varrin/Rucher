import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import * as z from 'zod/v4';
import type { Carnet } from '../carnet.ts';
import { AGENT_KINDS, KIND_REQUIRED, PROMOTE_KIND_REQUIRED } from '../agents.ts';
import { loadGlobalConfig } from '../config/load.ts';
import { loadProfiles, profileLookup } from '../config/profiles.ts';
import { resolveRun, sourceLabel } from '../config/resolve.ts';
import { BACKENDS } from '../config/schema.ts';
import { EVENT_TYPES } from '../events.ts';
import { attachmentInput } from '../agent-json.ts';
import { FINDING_DECISIONS, FINDING_ROUTES, FINDING_SEVERITIES, SPAWN_KINDS } from '../findings.ts';
import {
  answerQuestionsText,
  decideText,
  kindAction,
  findingsBrief,
  findingsText,
  finishWithItems,
  injectReport,
  nextAgent,
  reportSummary,
  openQuestionsText,
  promoteText,
  reviewContext,
} from '../kinds.ts';
import { MAX_ALTERNATIVES } from '../questions.ts';
import { reportPath, reportsDirectory } from '../paths.ts';
import { sandboxRemovedSuffix } from '../sandbox.ts';
import { hostById } from '../hosts/host.ts';
import { memoryHalfLife, type Note, NOTE_KINDS } from '../notes.ts';
import { formatEventLine, resumeContext, sessionLabel } from '../resume.ts';
import {
  type AgentStatus,
  EMOJI,
  OPEN_AGENT_STATUSES,
  USER_ACTION_STATUSES,
} from '../status/model.ts';
import { renderAgentLine, renderTableLine } from '../status/render.ts';
import { AGENT_STEPS, stepAgent } from '../steps.ts';

export interface ToolOutput {
  text: string;
}

export interface ToolDefinition<Schema extends z.ZodObject = z.ZodObject> {
  name: string;
  description: string;
  schema: Schema;
  run: (carnet: Carnet, sessionId: string, args: z.infer<Schema>) => ToolOutput;
}

function defineTool<Schema extends z.ZodObject>(
  definition: ToolDefinition<Schema>,
): ToolDefinition<Schema> {
  return definition;
}

const session = z
  .string()
  .optional()
  .describe('Session to target (name, id or id prefix). Omit for the current session.');

const agentName = z.string().min(1).describe('Short agent name, no paths');

const agentStart = defineTool({
  name: 'agent_start',
  description:
    'Main agent only. Register a fork before dispatching it (launch it in a later message). Logs `started`. The result gives the report destination in the workspace, where agent_done copies the report.',
  schema: z.object({
    name: agentName.describe(
      'Short name for the task, no paths and no kind word (plan, rv, impl…): it stays when the agent is promoted',
    ),
    task: z.string().min(1).describe('One-line task given to the fork'),
    kind: z
      .enum(AGENT_KINDS, { error: KIND_REQUIRED })
      .describe(
        'Agent type, required: research (reads, reports for the main), plan (plans a wanted change and asks its questions; a Rucher fork, never the built-in Plan subagent), implement (writes code, the only kind with a worktree), review (reads a diff, reports findings)',
      ),
    target: z
      .string()
      .optional()
      .describe('Review only, required there: the implement agent it reviews, or main[:<range>]'),
    base_commit: z.string().optional().describe('Commit the fork starts from'),
    worktree: z.string().optional().describe('Implement only: worktree path when the fork has one'),
    sandbox: z
      .string()
      .optional()
      .describe(
        "Research or plan only: throwaway folder under the run directory's sandboxes folder, created empty, writable by the agent, removed when it closes",
      ),
    cold: z
      .boolean()
      .optional()
      .describe('Research only: launched cold (--cold). A review is always cold'),
    model: z
      .string()
      .min(1)
      .optional()
      .describe('Cold agents only, when the human gave --model: launch override of the model'),
    backend: z
      .enum(BACKENDS)
      .optional()
      .describe('Cold agents only, when the human gave --backend: launch override of the backend'),
    attachments: z
      .array(attachmentInput)
      .optional()
      .describe(
        "What the agent starts from. After triage, an agent started for findings gets {type: 'findings', review: <review name>, n: [..]}: those findings must be spawned for this name, and Carnet links them to it",
      ),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const workspace = carnet.workspace;
    const cold = args.kind === 'review' || (args.kind === 'research' && args.cold === true);
    const run = resolveRun({
      kind: args.kind,
      context: cold ? 'cold' : 'fork',
      override: { backend: args.backend, model: args.model },
      host: 'claude-code',
      config: {
        global: loadGlobalConfig(carnet.env),
        workspace: workspace?.config,
        profiles: profileLookup(loadProfiles(carnet.env, workspace)),
      },
    });
    const model = cold && run.model ? `\nModel: ${run.model} (${sourceLabel(run.source)})` : '';
    const agent = carnet.agents.start(sessionId, {
      name: args.name,
      task: args.task,
      kind: args.kind,
      target: args.target,
      baseCommit: args.base_commit,
      worktree: args.worktree,
      sandbox: args.sandbox,
      backend: run.backend,
      model: run.model,
      context: cold ? 'cold' : 'fork',
      attachments:
        args.attachments && carnet.agents.resolveAttachments(sessionId, args.attachments),
    });
    const extra = `${agent.sandbox ? `\nSandbox: ${agent.sandbox}` : ''}${model}`;
    if (!workspace) {
      return {
        text: `${EMOJI.running} ${agent.name} started outside any workspace\nNo report destination: the report stays where the fork writes it${extra}`,
      };
    }
    mkdirSync(reportsDirectory(workspace), { recursive: true });
    return {
      text: `${EMOJI.running} ${agent.name} started in workspace ${workspace.name}\nReport destination: ${reportPath(workspace, agent.name, agent.id)}${extra}`,
    };
  },
});

const agentUpdate = defineTool({
  name: 'agent_update',
  description:
    "Set an agent's status and note. Forks: status running at progress. Main agent: only for moves agent_step does not cover, and blocked_on when an agent waits on another agent (never 💬 discussing for that).",
  schema: z.object({
    name: agentName,
    status: z.enum(OPEN_AGENT_STATUSES).describe('Next action: running means the fork is working'),
    note: z.string().optional().describe('Under 60 characters, no paths, no backticks'),
    report_path: z.string().optional().describe('New absolute path of the report, when it moved'),
    blocked_on: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Open agent of this session it waits on: it leaves Waiting on you until that agent closes. null clears it',
      ),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const agent = carnet.agents.update(sessionId, args.name, {
      status: args.status,
      note: args.note,
      reportPath: args.report_path,
      blockedOn: args.blocked_on,
    });
    const text = renderAgentLine({
      name: agent.name,
      kind: agent.kind,
      status: agent.status,
      action: agent.blockedOn ? `→ ${agent.blockedOn}` : null,
      emoji: agent.status === 'closed' ? '' : EMOJI[agent.status],
      note: agent.note,
      pinned: agent.queueOrder !== null,
    });
    return { text };
  },
});

function copyReport(carnet: Carnet, sessionId: string, name: string, reportFile: string): string {
  if (!carnet.workspace) return reportFile;
  const agent = carnet.agents.require(sessionId, name);
  const destination = reportPath(carnet.workspace, agent.name, agent.id);
  if (resolve(reportFile) === destination || !existsSync(reportFile)) return reportFile;
  mkdirSync(reportsDirectory(carnet.workspace), { recursive: true });
  copyFileSync(reportFile, destination);
  return destination;
}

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
  route: z
    .enum(FINDING_ROUTES)
    .optional()
    .describe(
      'How you would fix it, when you have a view: send back (to the implement agent, only before it is applied), in main, or a new implement, plan or research agent',
    ),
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
  description:
    'Forks call this as their LAST tool action, then reply with one line that carries no results. Copies the report to the workspace report destination. Pass questions (and findings for a review) here only, never in the report: Carnet writes them into it. The agent then waits on ❓ answer when questions are open, else 📥 apply (implement) or 👀 review.',
  schema: z.object({
    name: agentName,
    report_path: z.string().min(1).describe('Absolute path of the markdown report'),
    questions: z
      .array(questionInput)
      .optional()
      .describe('Choices left to the human, each with a recommendation'),
    findings: z.array(findingInput).optional().describe('Review agents only'),
    has_questions: z
      .boolean()
      .optional()
      .describe('Only when the report asks something outside questions'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const agent = finishWithItems(carnet, sessionId, args.name, {
      reportPath: copyReport(carnet, sessionId, args.name, args.report_path),
      questions: args.questions,
      findings: args.findings,
      hasQuestions: args.has_questions,
    });
    const outcome = doneOutcome(agent.name, agent.pendingStatus ?? agent.status);
    const text =
      agent.status === 'running'
        ? `${outcome} once you stop; reply now with one line that carries no results`
        : outcome;
    return { text };
  },
});

const agentDrop = defineTool({
  name: 'agent_drop',
  description:
    'Main agent only. Close an agent once its work is committed or abandoned. It leaves the status view; history stays in the journal.',
  schema: z.object({
    name: agentName,
    reason: z.string().optional().describe('Why it is closed, for the journal'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const agent = carnet.agents.drop(sessionId, args.name, args.reason);
    return { text: `${agent.name} closed${sandboxRemovedSuffix(agent.sandboxRemoved)}` };
  },
});

const agentList = defineTool({
  name: 'agent_list',
  description:
    'List the open agents of the session: kind, status, next action, note, task and report path.',
  schema: z.object({
    kind: z.enum(AGENT_KINDS).optional().describe('Only agents of this kind'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const agents = carnet.agents
      .list(sessionId)
      .filter((agent) => !args.kind || agent.kind === args.kind);
    const lines = agents.map((agent) => {
      const emoji = agent.status === 'closed' ? '' : EMOJI[agent.status];
      const action = agent.status === 'running' ? '' : ` → ${kindAction(agent)}`;
      const target = agent.target ? ` on ${agent.target}` : '';
      const blocked = agent.blockedOn ? ` blocked on ${agent.blockedOn}` : '';
      const note = agent.note ? ` — ${agent.note}` : '';
      const report = agent.reportPath ? ` (report: ${agent.reportPath})` : '';
      const sandbox = agent.sandbox ? ` (sandbox: ${agent.sandbox})` : '';
      return `${emoji} ${agent.name} ${agent.kind}${target} [${agent.status}]${blocked}${action}${note}${report}${sandbox}`;
    });
    return { text: lines.length ? lines.join('\n') : 'no open agents' };
  },
});

const agentQuestions = defineTool({
  name: 'agent_questions',
  description:
    "Main agent only. An agent's open questions, numbered n/total, each with its recommendation and alternatives. Ask them one at a time unless the human wants them as text.",
  schema: z.object({ name: agentName, session }),
  run: (carnet, sessionId, args) => ({
    text: openQuestionsText(carnet, sessionId, args.name),
  }),
});

const agentAnswer = defineTool({
  name: 'agent_answer',
  description:
    "Main agent only. Record the human's answers, one or several at once. Appends them to the report. With the last answer, logs answered and moves the agent on: a plan agent to 👀 review with its plan to validate, an implement to 📥 apply.",
  schema: z.object({
    name: agentName,
    answers: z.array(z.object({ n: z.number().int().min(1), answer: z.string().min(1) })).min(1),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: answerQuestionsText(carnet, sessionId, args.name, args.answers),
  }),
});

const agentInject = defineTool({
  name: 'agent_inject',
  description:
    "Main agent only, when the human asks. Returns a report section for your context: 'For the main' by default, the plan for a plan or promoted agent. Logs injected; closes a research agent. Works on closed agents.",
  schema: z.object({
    name: agentName,
    section: z.string().optional().describe('Heading to extract instead of the default'),
    full: z.boolean().optional().describe('The whole report, only when the human asks'),
    echo: z
      .boolean()
      .optional()
      .describe('false: only confirm, when agent_report already showed the section'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: injectReport(carnet, sessionId, args.name, {
      section: args.section,
      full: args.full,
      echo: args.echo,
    }),
  }),
});

const agentReport = defineTool({
  name: 'agent_report',
  description:
    "Main agent only, when the human asks to handle an agent (/rucher:next): picks it (the named one, else the first of Waiting on you) and returns a short summary of its report by kind, read-only. Show it as is, then run the kind's next action.",
  schema: z.object({
    name: z
      .string()
      .min(1)
      .optional()
      .describe('Agent name or its start; omit for the first agent of Waiting on you'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const name = nextAgent(carnet, sessionId, args.name);
    return { text: name ? reportSummary(carnet, sessionId, name) : 'Nothing waiting on you.' };
  },
});

const agentPromote = defineTool({
  name: 'agent_promote',
  description:
    "Main agent only, when the human asks. Continues the same agent under another kind: a research into plan or implement, a plan into implement, keeping the previous report beside the new one. For implement, create the worktree first and pass it. Then resume the fork under the new kind's contract.",
  schema: z.object({
    name: agentName,
    kind: z
      .enum(['plan', 'implement'], { error: PROMOTE_KIND_REQUIRED })
      .describe('Kind the agent becomes: plan or implement'),
    worktree: z.string().optional().describe('Worktree created for the implementation'),
    base_commit: z.string().optional().describe('Commit the worktree starts from'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: promoteText(carnet, sessionId, args.name, {
      kind: args.kind,
      worktree: args.worktree,
      baseCommit: args.base_commit,
    }),
  }),
});

const reviewContextTool = defineTool({
  name: 'review_context',
  description:
    'Main agent only, before launching a review. What the reviewer needs about its target: task, report, worktree, base, plan and answers, or the main repo range.',
  schema: z.object({
    target: z.string().min(1).describe('Implement agent name, or main[:<range>]'),
    session,
  }),
  run: (carnet, sessionId, args) => ({ text: reviewContext(carnet, sessionId, args.target) }),
});

const reviewFindings = defineTool({
  name: 'review_findings',
  description:
    "Main agent only. A review's open findings, numbered n/total, in two groups each with its recommended route (send back, in main, implement, plan, research; the reviewer's when it gave one): to decide (no decision yet, blocking first, then the deferred ones, marked deferred) and to route (fix chosen, route pending). The last line names the next pass. Open ones only by default.",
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
  description:
    "Main agent only. Record the human's decision on findings, one or several at once. Pass 1: fix (chosen, routed in pass 2), deferred (Later: asked again next time, the review stays open) or ignored (reason required). Pass 2: sent (back to the implement agent), fixed (in main), spawned (a new agent: its planned agent name and kind) or ignored. At the end of a round, lists the sent findings not yet delivered; once no finding is open, logs triaged and closes the review.",
  schema: z.object({
    name: agentName,
    decisions: z
      .array(
        z.object({
          n: z.number().int().min(1),
          decision: z.enum(FINDING_DECISIONS),
          reason: z.string().optional(),
          agent: z
            .string()
            .min(1)
            .optional()
            .describe('Spawned only: the name of the agent planned for it'),
          kind: z.enum(SPAWN_KINDS).optional().describe('Spawned only: its kind'),
        }),
      )
      .min(1),
    override: z
      .boolean()
      .optional()
      .describe('Only to correct a mistake: re-decide findings already decided'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: decideText(carnet, sessionId, args.name, args.decisions, args.override === true),
  }),
});

const reviewBrief = defineTool({
  name: 'review_brief',
  description:
    "Main agent only, after triage. The brief of an agent started for some of a review's findings: the review, its target and the findings with their location and proposed fix. Put it in the agent's prompt as is, after its kind's contract. Read-only.",
  schema: z.object({
    name: agentName.describe('The review agent'),
    findings: z.array(z.number().int().min(1)).min(1).describe('Finding numbers of this agent'),
    kind: z.enum(SPAWN_KINDS).describe('Kind of the agent started for them'),
    session,
  }),
  run: (carnet, sessionId, args) => ({
    text: findingsBrief(carnet, sessionId, args.name, args.findings, args.kind),
  }),
});

const queueReorder = defineTool({
  name: 'queue_reorder',
  description:
    "Main agent only, when the human asks. Pin the order of 'Waiting on you': the named agents come first in the given order, each pin lasting until that agent's status changes. The others follow the default order: test, answer, validate, triage, apply, inject, the rest, then reviews with only deferred findings, longest waiting first.",
  schema: z.object({
    names: z.array(agentName).min(1).describe('Agent names in handling order'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    carnet.agents.reorderQueue(sessionId, args.names);
    const view = carnet.status.view(carnet.sessions.require(sessionId));
    const order = view.waiting.map((line) => line.name).join(', ');
    return {
      text: order ? `Waiting order: ${order}` : 'nothing waiting',
    };
  },
});

const tableSet = defineTool({
  name: 'table_set',
  description:
    'Main agent only. Set the Main line: what the main agent is handling, and the next human action once its turn ends. The hooks show ⚙️ while the main agent works, whatever this line says.',
  schema: z.object({
    text: z.string().min(1).describe('Under 60 characters, no paths, no backticks'),
    status: z
      .enum(USER_ACTION_STATUSES)
      .optional()
      .describe('Next human action once the turn ends; defaults to discussing'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const item = carnet.table.set(sessionId, { text: args.text, status: args.status });
    return { text: renderTableLine(item) };
  },
});

const agentStep = defineTool({
  name: 'agent_step',
  description:
    "Main agent only. One call per step of a fork's work: logs the event, moves the agent to the next human action and keeps the Main line in sync; the note replaces the agent's note. answered → apply (implement) or review, applying → Main line (implement only), applied → test, tested (optional) stays on test, committed (commit required) → closed, dropped (note = reason) → closed.",
  schema: z.object({
    name: agentName,
    step: z.enum(AGENT_STEPS),
    commit: z.string().optional().describe('Commit sha, for committed'),
    note: z.string().optional().describe('Short note for the journal; the reason for dropped'),
    next: z
      .enum(OPEN_AGENT_STATUSES)
      .optional()
      .describe('Override the next status, e.g. running when the fork resumes'),
    session,
  }),
  run: (carnet, sessionId, args) => ({ text: stepAgent(carnet, sessionId, args) }),
});

const tableClear = defineTool({
  name: 'table_clear',
  description: 'Main agent only. Empty the Main line.',
  schema: z.object({ session }),
  run: (carnet, sessionId) => {
    carnet.table.clear(sessionId);
    return { text: 'Main line cleared' };
  },
});

const logEvent = defineTool({
  name: 'log_event',
  description:
    'Append a journal event. agent_start, agent_done, agent_drop and agent_step already log theirs: use this only for events outside them.',
  schema: z.object({
    type: z.enum(EVENT_TYPES),
    agent: z.string().optional().describe('Agent concerned'),
    commit: z.string().optional().describe('Commit sha'),
    link: z.string().optional().describe('Report path or URL'),
    note: z.string().optional(),
    session,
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
  description:
    'Name the current session (or rename it) so it can be resumed later with `rucher resume <name>`. Makes it an active session, kept by the cleanups.',
  schema: z.object({
    name: sessionName,
    purpose: z.string().optional().describe('One line: what this session is for'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const named = carnet.sessions.name(sessionId, args.name, args.purpose);
    return {
      text: [
        `Session named ${named.name}.`,
        hostById(named.host).launch?.renameInstruction(named.name ?? args.name),
      ]
        .filter(Boolean)
        .join(' '),
    };
  },
});

const sessionList = defineTool({
  name: 'session_list',
  description:
    "List the workspace's sessions, most recently active first. Temp and archived ones are hidden unless asked.",
  schema: z.object({
    include_temp: z.boolean().optional(),
    include_archived: z.boolean().optional(),
    session,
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
  description:
    'Main agent only. Archive a session by name, id or id prefix: its open agents are closed and it leaves the lists. History stays in the journal.',
  schema: z.object({
    name: z.string().trim().min(1).describe('Session name, id or id prefix'),
    session,
  }),
  run: (carnet, _sessionId, args) => {
    const dropped = carnet.sessions.drop(carnet.sessions.find(args.name).id);
    return { text: `Session ${sessionLabel(dropped)} archived` };
  },
});

const sessionResumeInfo = defineTool({
  name: 'session_resume_info',
  description:
    'What a session was doing: its status view and last events, plus the command to resume it. Defaults to the current session.',
  schema: z.object({
    name: z.string().trim().min(1).optional().describe('Session name, id or id prefix'),
    session,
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
  description: 'Read the last journal events of the session, oldest first.',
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

const noteId = z.number().int().positive().describe('Note id, as shown by note_list (#14 is 14)');

export function noteLine(note: Note): string {
  const repos = note.repos.length ? ` [${note.repos.join(', ')}]` : '';
  return `#${note.id} ${note.kind}${repos} ${note.text}`;
}

const noteAdd = defineTool({
  name: 'note_add',
  description:
    "Main agent only. Record what the workspace learned (learning), decided (decision) or tried and gave up (dead_end), at the end of a step. One claim under 200 characters with its reason, no markdown. `repos` only when it applies to some of the workspace's repos; omit it for a general note. A result listing similar notes means a likely duplicate: drop or replace instead of piling up.",
  schema: z.object({
    kind: z.enum(NOTE_KINDS),
    text: z.string().min(1).describe('One claim with its reason, under 200 characters'),
    repos: z
      .array(z.string().min(1))
      .optional()
      .describe('Repo names of the workspace; omit for a general note'),
    agent: z.string().optional().describe('Fork the note comes from'),
    session,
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
  description:
    "The workspace's active notes, dead ends first, then decisions, then learnings, most cited first. Filter by kind, repo, general (notes without repo) or a substring query. Check it before trying an approach.",
  schema: z.object({
    kind: z.enum(NOTE_KINDS).optional(),
    repo: z.string().optional().describe('Notes of this repo'),
    general: z.boolean().optional().describe('Only notes without repo'),
    query: z.string().optional().describe('Substring of the text'),
    include_dropped: z.boolean().optional(),
    session,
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
  description:
    'Main agent only. Close a note that proved wrong or outdated: it stays in the history, marked dropped with the reason. Pass replaced_by when a corrected note replaces it.',
  schema: z.object({
    id: noteId,
    reason: z.string().min(1).describe('Why the note is no longer true'),
    replaced_by: z.number().int().positive().optional().describe('Id of the note replacing it'),
    session,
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
  description:
    'Cite a note that changed what you did (avoided, followed or adjusted something), with what it changed. Never for a plain read. Citations decide which notes come first.',
  schema: z.object({
    id: noteId,
    why: z.string().min(1).describe('What the note changed, short'),
    agent: z.string().optional().describe('Fork citing it, when not the main agent'),
    session,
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
  reviewContextTool,
  reviewFindings,
  reviewDecide,
  reviewBrief,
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
