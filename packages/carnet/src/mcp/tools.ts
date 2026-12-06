import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import * as z from 'zod/v4';
import type { Carnet } from '../carnet.ts';
import { KIND_REQUIRED, agentMode, PROMOTE_KIND_REQUIRED } from '../agents.ts';
import { loadGlobalConfig } from '../config/load.ts';
import { loadProfiles, profileLookup } from '../config/profiles.ts';
import { resolveConfig, resolveRun, sourceLabel } from '../config/resolve.ts';
import { BACKENDS } from '../config/schema.ts';
import { EVENT_TYPES } from '../events.ts';
import { attachmentInput, deliverable, recommendedThen } from '../agent-json.ts';
import { kindDefOf } from '../kind-registry.ts';
import { gestureWord } from '../end-steps.ts';
import { FINDING_DECISIONS, FINDING_SEVERITIES } from '../findings.ts';
import {
  answerQuestionsText,
  decideText,
  findingsText,
  finishWithItems,
  injectReport,
  nextAgent,
  reportSummary,
  openQuestionsText,
  launchText,
  promoteText,
} from '../kinds.ts';
import { MAX_ALTERNATIVES } from '../questions.ts';
import { referenceLine } from '../references.ts';
import { CarnetError } from '../errors.ts';
import { renderBrief } from './brief.ts';
import { reportPath, reportsDirectory } from '../paths.ts';
import { sandboxRemovedSuffix } from '../sandbox.ts';
import { usableWorkspaceConfig } from '../workspace/workspace.ts';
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
import { formatTokens } from '../usage.ts';
import { AGENT_STEPS, stepAgent } from '../steps.ts';

export interface ToolOutput {
  text: string;
}

export type ToolAccess = 'read' | 'write';
export type ToolCaller = 'main' | 'agent' | 'any';

export interface ToolDefinition<Schema extends z.ZodObject = z.ZodObject> {
  name: string;
  // A read never writes: no session row, no touch, no status line refresh.
  access: ToolAccess;
  // Who may call it when the process is bound to an agent; main tools are refused there.
  caller: ToolCaller;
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

const PLUGIN_UPDATE_HINT =
  'An older rucher plugin never passes one: update the plugin and restart the session.';
// Only a fork inherits the main's context, so its size is the reason to suggest cold.
function mainContextLine(carnet: Carnet, sessionId: string, cold: boolean): string {
  if (cold) return '';
  const session = carnet.sessions.get(sessionId);
  if (!session) return '';
  const launch = hostById(session.host).launch;
  const transcript = launch
    ?.transcriptFiles(session, carnet.env)
    .find((path) => path.endsWith('.jsonl'));
  const tokens = transcript ? launch?.lastContext?.(transcript) : undefined;
  if (!tokens) return '';
  const coldAbove = coldAboveSetting(carnet);
  const above = typeof coldAbove === 'number' && tokens > coldAbove;
  return `\nMain context: ${formatTokens(tokens)}${above ? `, above context.coldAbove (${formatTokens(coldAbove)}): suggest --cold to the human` : ''}`;
}

// A fork must start even when a config file is broken, so the hint reads it leniently.
function coldAboveSetting(carnet: Carnet): unknown {
  try {
    const workspace = carnet.workspace;
    return resolveConfig({
      global: loadGlobalConfig(carnet.env),
      workspace: usableWorkspaceConfig(workspace),
      profiles: profileLookup(loadProfiles(carnet.env, workspace)),
    }).values.get('context.coldAbove');
  } catch {
    return undefined;
  }
}

const agentStart = defineTool({
  name: 'agent_start',
  access: 'write',
  caller: 'main',
  description:
    'Main only. Register an agent before launching it in a later message; returns its report destination and the exact launch.',
  schema: z.object({
    name: agentName.describe('Short task name, no path, no kind word; kept on promotion'),
    task: z.string().min(1).describe('One-line task given to the fork'),
    kind: z
      .string({ error: KIND_REQUIRED })
      .min(1, { error: KIND_REQUIRED })
      .describe(
        'research (answers a question), plan (plans a change, asks questions), implement (codes in a worktree), review (reads a diff, reports findings), or a custom one',
      ),
    target: z
      .string()
      .optional()
      .describe('Required by review kinds: agent name or main[:<range>]'),
    base_commit: z.string().optional().describe('Commit the fork starts from'),
    worktree: z.string().optional().describe('Worktree kinds: worktree path when the fork has one'),
    sandbox: z
      .string()
      .optional()
      .describe(
        'Read-only kinds only: throwaway writable folder under the sandboxes folder, removed at close',
      ),
    cold: z.boolean().optional().describe('--cold: launch cold; the default comes from the kind'),
    fork: z
      .boolean()
      .optional()
      .describe('--fork: launch as a fork when the kind defaults to cold'),
    model: z.string().min(1).optional().describe('Cold agents only: --model override'),
    backend: z.enum(BACKENDS).optional().describe('Cold agents only: --backend override'),
    mission: z
      .string()
      .optional()
      .describe(
        'A few lines: goal, what was settled, what to return. Required when cold; attach, never paste',
      ),
    attachments: z
      .array(attachmentInput)
      .optional()
      .describe(
        'By reference, read with agent_brief: doc {path}, ref {id}, deliverable {agent, section}, for_main {agent}, notes {ids|query}; after triage, findings {review, n: [..]} spawned for this name',
      ),
  }),
  run: (carnet, sessionId, args) => {
    const workspace = carnet.workspace;
    const kindDef = carnet.kindDefinition(args.kind);
    const cold = agentMode(kindDef, { cold: args.cold, fork: args.fork }) === 'cold';
    const run = resolveRun({
      kind: args.kind,
      context: cold ? 'cold' : 'fork',
      override: { backend: args.backend, model: args.model },
      host: 'claude-code',
      config: cold
        ? {
            global: loadGlobalConfig(carnet.env),
            workspace: usableWorkspaceConfig(workspace),
            profiles: profileLookup(loadProfiles(carnet.env, workspace)),
          }
        : undefined,
    });
    if (cold && !args.mission?.trim()) {
      throw new CarnetError(
        'MISSION_REQUIRED',
        `${args.name} runs cold and does not see the conversation: pass a mission. ${PLUGIN_UPDATE_HINT}`,
      );
    }
    const model = cold && run.model ? `\nModel: ${run.model} (${sourceLabel(run.source)})` : '';
    const agent = carnet.agents.startWith(
      sessionId,
      {
        name: args.name,
        task: args.task,
        kind: args.kind,
        kindDef,
        target: args.target,
        baseCommit: args.base_commit,
        worktree: args.worktree,
        sandbox: args.sandbox,
        backend: run.backend,
        model: run.model,
        context: cold ? 'cold' : 'fork',
        mission: args.mission,
      },
      args.attachments,
    );
    const briefLine =
      agent.mission || agent.attachments?.length
        ? `\nBrief: ${agent.attachments?.length ?? 0} attachments, the agent reads it with agent_brief`
        : '';
    const extra = `${agent.sandbox ? `\nSandbox: ${agent.sandbox}` : ''}${briefLine}${model}\n${launchText(agent)}${mainContextLine(carnet, sessionId, cold)}`;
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
  access: 'write',
  caller: 'any',
  description:
    "Set an agent's status and note. Forks: running at progress. Main: only moves agent_step lacks, and blocked_on when an agent waits on another.",
  schema: z.object({
    name: agentName,
    status: z.enum(OPEN_AGENT_STATUSES).describe('Next action; running while the fork works'),
    note: z.string().optional().describe('Under 60 characters, no paths, no backticks'),
    report_path: z.string().optional().describe('New absolute path of the report, when it moved'),
    blocked_on: z
      .string()
      .nullable()
      .optional()
      .describe('Open agent it waits on, out of Waiting on you until that one closes; null clears'),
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
      tag: kindDefOf(agent),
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
    'Forks: LAST tool action, then reply one line without results. Copies the report; questions (and review findings) go here only, never in the report.',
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
    const { agent, ignored } = finishWithItems(carnet, sessionId, args.name, {
      reportPath: copyReport(carnet, sessionId, args.name, args.report_path),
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
    const agents = carnet.agents
      .list(sessionId)
      .filter((agent) => !args.kind || agent.kind === args.kind);
    const lines = agents.map((agent) => {
      const emoji = agent.status === 'closed' ? '' : EMOJI[agent.status];
      const action = agent.status === 'running' ? '' : ` → ${gestureWord(agent)}`;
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
  description: "Main only. Record the human's answers; the last one moves the agent on.",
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
  description:
    "Main only, when asked. A report section for your context ('For the main', a plan's outline); never closes it.",
  schema: z.object({
    name: agentName,
    section: z.string().optional().describe('Heading to extract instead of the default'),
    full: z.boolean().optional().describe('The whole report, only when the human asks'),
    echo: z.boolean().optional().describe('false: confirm only, agent_report showed it'),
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
  access: 'read',
  caller: 'main',
  description:
    "Main only, on /rucher:next: summary of an agent's report (named, else first waiting), then the steps of its next action. Show the summary as is, follow the steps.",
  schema: z.object({
    name: z.string().min(1).optional().describe('Name or its start; omit for the first waiting'),
    session,
  }),
  run: (carnet, sessionId, args) => {
    const name = nextAgent(carnet, sessionId, args.name);
    return { text: name ? reportSummary(carnet, sessionId, name) : 'Nothing waiting on you.' };
  },
});

const agentPromote = defineTool({
  name: 'agent_promote',
  access: 'write',
  caller: 'main',
  description:
    'Main only, when asked. Continue an agent as a kind its then promotes to (pass the worktree for implement): send the fork the message line it returns, or relaunch it cold.',
  schema: z.object({
    name: agentName,
    kind: z
      .string({ error: PROMOTE_KIND_REQUIRED })
      .min(1, { error: PROMOTE_KIND_REQUIRED })
      .describe('plan, implement, or a kind its then names'),
    worktree: z.string().optional().describe('Worktree for implement'),
    base_commit: z.string().optional().describe('Worktree base commit'),
    cold: z.boolean().optional().describe('--cold: relaunch cold with the kept report attached'),
    fork: z.boolean().optional().describe('--fork: resume the fork when the kind defaults to cold'),
    mission: z.string().optional().describe('Required when it continues cold'),
  }),
  run: (carnet, sessionId, args) => ({
    text: promoteText(carnet, sessionId, args.name, {
      kind: args.kind,
      worktree: args.worktree,
      baseCommit: args.base_commit,
      cold: args.cold,
      fork: args.fork,
      mission: args.mission,
    }),
  }),
});

const reviewFindings = defineTool({
  name: 'review_findings',
  access: 'read',
  caller: 'main',
  description:
    "Main only. A review's open findings with recommended routes (the reviewer's when given): to decide (deferred ones last), then to route; the last line names the next pass.",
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
    'Main only. Record decisions on findings. Pass 1: fix, deferred (review stays open) or ignored (reason required). Pass 2: sent, fixed (in main), spawned (planned agent name and kind) or ignored. Closes the review once no finding is open. An override that leaves a finding open reopens a closed review.',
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
    'Reference documents of the session, or also of one agent: title, path, size. Read them by path.',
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

// Tools removed in 0.4.0 stay listed so a session running an older plugin gets a clear refusal
// instead of an unknown-tool error.
function removedTool(name: string) {
  return defineTool({
    name,
    access: 'read',
    caller: 'any',
    description: 'Removed.',
    schema: z.looseObject({}),
    run: () => {
      throw new CarnetError(
        'PLUGIN_OUTDATED',
        `${name} was removed: this plugin is older than the rucher CLI. Update the plugin and restart the session.`,
      );
    },
  });
}

const reviewContext = removedTool('review_context');
const reviewBrief = removedTool('review_brief');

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
    const view = carnet.status.view(carnet.sessions.require(sessionId));
    const order = view.waiting.map((line) => line.name).join(', ');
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
  description:
    "Main only. One call per step of a fork's work. answered → apply or review, applying (implement), applied → test, tested, committed (commit required) → closed, dropped (note = reason) → closed.",
  schema: z.object({
    name: agentName,
    step: z.enum(AGENT_STEPS),
    commit: z.string().optional().describe('Commit sha, for committed'),
    note: z.string().optional().describe('Journal note; the reason for dropped'),
    next: z.enum(OPEN_AGENT_STATUSES).optional().describe('Override the next status, e.g. running'),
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
        hostById(named.host).launch?.renameInstruction(named.name ?? args.name),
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
    'Cite a note that changed what you did, never for a plain read; citations rank notes.',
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
  reviewContext,
  reviewBrief,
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
