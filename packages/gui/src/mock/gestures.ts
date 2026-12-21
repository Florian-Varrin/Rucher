import {
  DISCUSS,
  type FindingData,
  type MethodResult,
  type QuestionData,
  type ReportSummaryData,
} from '@rucher/protocol';
import agentReport from '@rucher/protocol/fixtures/agent.report.json' with { type: 'json' };
import findingsList from '@rucher/protocol/fixtures/findings.list.json' with { type: 'json' };
import questionsList from '@rucher/protocol/fixtures/questions.list.json' with { type: 'json' };

type Snapshot = MethodResult<'state.snapshot'>;
type AgentView = Snapshot['workspaces'][number]['sessions'][number]['agents'][number];

export const NOT_HANDLED = Symbol('not handled');

const PLAN = questionsList.request.params.agent;
const REVIEW = findingsList.request.params.agent;
const IMPLEMENT = 'redis-impl';
const RESEARCH = 'redis-survey';
const BLOCKED = 'redis-bench';
const REPORTS = '/home/dev/.local/share/rucher/workspaces/shop/reports';
const USER_STATUSES = ['discussing', 'answer', 'review', 'apply', 'test', 'blocked'];

let nextId = 900;

function agentView(name: string, kind: string, status: string, action: string): AgentView {
  return {
    id: ++nextId,
    name,
    kind,
    abbr: kind.slice(0, 2),
    status,
    gesture: action,
    action,
    detail: {},
    blockedOn: null,
    blocked: false,
    blockedCause: null,
    note: null,
    pinned: false,
    later: null,
    laterAfter: null,
    recalled: false,
    promotedFrom: null,
    reportPath: null,
    sandbox: null,
    target: null,
    harness: 'claude-code',
    model: kind === 'implement' ? 'claude-opus-4-5-20251101' : 'sonnet',
    effort: kind === 'implement' ? 'high' : null,
    step: null,
    actionText: null,
    runTag: null,
  };
}

// The fixtures' plan with questions, review with findings and an implement agent waiting on a
// permission, in the fixture session, plus the main's AskUserQuestion: the gestures' cards and
// in-place permissions can be clicked without a server. A research agent to inject and one blocked
// by its environment take the report card's gestures. A launch is the mock server's.
export function mockGestures(state: Snapshot, changed: (session: string) => void) {
  const session = state.workspaces[0]!.sessions[0]!;
  const questions = structuredClone(questionsList.response.result.questions) as QuestionData[];
  const findings = structuredClone(findingsList.response.result.findings) as FindingData[];
  const routes = findingsList.response.result.routes;
  const discussing = { questions: [] as number[], findings: [] as number[] };

  const plan = agentView(PLAN, 'plan', 'answer', 'answer');
  const review = agentView(REVIEW, 'review', 'review', 'triage');
  review.target = IMPLEMENT;
  const implement = agentView(IMPLEMENT, 'implement', 'running', 'running');
  const research = agentView(RESEARCH, 'research', 'review', 'inject');
  const blocked = agentView(BLOCKED, 'research', 'blocked', 'unblock');
  blocked.blockedCause = 'no Redis on localhost:6379';
  for (const agent of [plan, review, research, blocked]) {
    agent.reportPath = `${REPORTS}/${agent.name}-${agent.id}.md`;
  }
  session.agents.push(plan, review, implement, research, blocked);
  state.runners.push({
    session: session.id,
    agent: IMPLEMENT,
    harness: 'claude-code',
    activity: 'waiting',
    permissions: [
      {
        id: 'perm-impl',
        tool: 'Bash',
        line: 'runs `pnpm test`',
        category: 'run',
        raw: { command: 'pnpm test' },
        toolCallId: 'toolu_impl',
        cause: 'mode',
        sessionGrants: ['Bash(pnpm test:*)'],
      },
    ],
    compact: true,
    images: true,
  });
  state.runners[0]!.permissions.push({
    id: 'perm-ask',
    tool: 'AskUserQuestion',
    line: 'uses AskUserQuestion',
    category: 'other',
    toolCallId: 'toolu_ask',
    raw: {
      questions: [
        {
          question: 'Which cache store for the sessions?',
          header: 'Store',
          options: [
            { label: 'Redis', description: 'already deployed' },
            { label: 'Memory', description: 'lost on restart' },
          ],
          multiSelect: false,
        },
      ],
    },
  });

  function refreshView(notify = true): void {
    const open = questions.filter((question) => question.answer === null).length;
    plan.detail = open ? { questions: open } : {};
    const pending = findings.filter(
      (finding) => finding.decision === null || ['fix', 'deferred'].includes(finding.decision),
    );
    review.detail = {
      findings: {
        pending: pending.length,
        blocking: pending.filter((finding) => finding.severity === 'blocking').length,
        deferred: pending.filter((finding) => finding.decision === 'deferred').length,
      },
    };
    const live = session.agents.filter((agent) => agent.status !== 'closed');
    session.agents = live;
    session.waiting = live.filter((agent) => USER_STATUSES.includes(agent.status));
    session.running = live.filter((agent) => agent.status === 'running');
    if (notify) changed(session.id);
  }
  refreshView(false);

  function answer(params: Record<string, unknown>) {
    const answers = params.answers as { n: number; answer: string }[];
    let later = 0;
    for (const item of answers) {
      const keyword = item.answer.trim().toLowerCase();
      if (keyword === 'later') later++;
      else if (keyword === DISCUSS) discussing.questions.push(item.n);
      else {
        const question = questions.find((candidate) => candidate.n === item.n)!;
        question.answer = item.answer;
        question.answeredAt = new Date().toISOString();
        discussing.questions = discussing.questions.filter((n) => n !== item.n);
      }
    }
    const open = questions.filter((question) => question.answer === null).length;
    if (!open) {
      plan.status = 'review';
      plan.action = 'validate';
    }
    queueMicrotask(() => refreshView());
    return {
      agent: plan,
      answered: answers.length - later,
      later,
      open,
      total: questions.length,
      discussing: answers.filter((item) => item.answer === DISCUSS).map((item) => item.n),
      status: open ? null : 'review',
    };
  }

  function decide(params: Record<string, unknown>) {
    const decisions = params.decisions as {
      n: number;
      decision: string;
      reason?: string;
      agent?: string;
      kind?: string;
    }[];
    for (const item of decisions) {
      if (item.decision === DISCUSS) {
        discussing.findings.push(item.n);
        continue;
      }
      const finding = findings.find((candidate) => candidate.n === item.n)!;
      finding.decision = item.decision as FindingData['decision'];
      finding.reason = item.reason ?? null;
      finding.spawnName = item.agent ?? null;
      finding.spawnKind = item.kind ?? null;
      discussing.findings = discussing.findings.filter((n) => n !== item.n);
    }
    const count = (decision: FindingData['decision']) =>
      findings.filter((finding) => finding.decision === decision).length;
    const toDecide = count(null);
    const toRoute = count('fix');
    const deferred = count('deferred');
    const ended = toDecide + toRoute === 0;
    const sent = ended
      ? findings.filter((finding) => finding.decision === 'sent' && !finding.deliveredAt)
      : [];
    for (const finding of sent) finding.deliveredAt = new Date().toISOString();
    let outcome: 'pending' | 'deferred' | 'closed' = 'pending';
    let note: string | undefined;
    if (ended && deferred > 0) outcome = 'deferred';
    else if (ended) {
      outcome = 'closed';
      note = `${count('sent')} sent, ${count('fixed')} fixed, ${count('ignored')} ignored`;
      review.status = 'closed';
    }
    queueMicrotask(() => refreshView());
    return {
      agent: review,
      decided: decisions.filter((item) => item.decision !== DISCUSS).length,
      discussing: decisions.filter((item) => item.decision === DISCUSS).map((item) => item.n),
      findings,
      toDecide,
      toRoute,
      deferred,
      sent: sent.map((finding) => finding.n),
      outcome,
      launched: [],
      proposals: [],
      ...(note ? { note } : {}),
    };
  }

  function agentNamed(name: unknown): AgentView {
    const found = session.agents.find((agent) => agent.name === name);
    if (!found) throw new Error(`No agent ${String(name)}`);
    return found;
  }

  function summary(agent: AgentView): ReportSummaryData {
    const base = {
      agent,
      reportPath: agent.reportPath ?? `${REPORTS}/${agent.name}.md`,
      options: [],
    };
    switch (agent.name) {
      case PLAN: {
        const open = questions.filter((question) => question.answer === null).length;
        const fixture = agentReport.response.result.summary;
        return {
          ...base,
          plan: fixture.plan,
          questions: { open, total: questions.length },
          recommendedThen: fixture.recommendedThen,
          then: fixture.then,
        };
      }
      case REVIEW:
        return {
          ...base,
          findings: {
            verdict: ['Two problems to fix before applying.'],
            pending: { blocking: 1, to_fix: 1, suggestion: 1 },
            toRoute: 0,
            deferred: 0,
            notVerified: [],
          },
        };
      case BLOCKED:
        return { ...base, blocked: ['Tried redis-cli ping: connection refused.'] };
      default:
        return {
          ...base,
          report: {
            forMain: ['ioredis: pipelining and cluster support, already in use.'],
            gaps: [],
          },
          recommendedThen: { then: 'inject', reason: 'the answer is short' },
          then: ['inject', 'promote plan', 'promote implement'],
        };
    }
  }

  function moved(agent: AgentView, status: string, action: string): AgentView {
    agent.status = status;
    agent.action = action;
    agent.gesture = action;
    agent.blockedCause = null;
    queueMicrotask(() => refreshView());
    return agent;
  }

  return (method: string, params: Record<string, unknown>): unknown => {
    switch (method) {
      case 'agent.context': {
        const agent = agentNamed(params.agent);
        return {
          name: agent.name,
          kind: agent.kind,
          context: 'cold',
          task: agent.name,
          mission: `${agent.name}.`,
          attachments: [],
        };
      }
      case 'agent.report': {
        const agent = params.agent
          ? agentNamed(params.agent)
          : session.agents.find((candidate) => USER_STATUSES.includes(candidate.status));
        return { summary: agent ? summary(agent) : null };
      }
      case 'agent.inject': {
        const forMain = summary(agentNamed(params.agent)).report?.forMain ?? [];
        return { part: 'for the main', lineCount: forMain.length, text: forMain.join('\n') };
      }
      case 'agent.promote': {
        const agent = agentNamed(params.agent);
        agent.promotedFrom = agent.kind;
        agent.kind = String(params.kind);
        agent.abbr = agent.kind.slice(0, 2);
        return {
          agent: moved(agent, 'running', 'running'),
          mode: params.mode ?? (params.mission ? 'cold' : 'fork'),
        };
      }
      case 'agent.modify':
        return { agent: moved(agentNamed(params.agent), 'running', 'running') };
      case 'agent.close':
        return {
          agent: moved(agentNamed(params.agent), 'closed', 'closed'),
          sandboxRemoved: false,
        };
      case 'questions.list':
        return {
          questions: params.all ? questions : questions.filter((item) => item.answer === null),
          discussing: discussing.questions,
        };
      case 'questions.answer':
        return answer(params);
      case 'findings.list':
        return {
          findings,
          discussing: discussing.findings,
          routes,
          inRun: findingsList.response.result.inRun,
        };
      case 'findings.decide':
        return decide(params);
    }
    return NOT_HANDLED;
  };
}
