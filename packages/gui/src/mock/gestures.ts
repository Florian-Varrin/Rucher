import {
  DISCUSS,
  type FindingData,
  type MethodResult,
  type NextOptionData,
  type QuestionData,
  type ReportSummaryData,
  RucherError,
  type Thread,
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
    job: null,
    contextTokens: null,
  };
}

// The fixtures' plan with questions, review with findings and an implement agent waiting on a
// permission, in the fixture session, plus the main's AskUserQuestion: every gesture can be played
// without a server. A research agent to inject and one blocked by its environment take the gestures
// on a report. A launch is the mock server's.
export function mockGestures(state: Snapshot, changed: (session: string) => void) {
  const session = state.workspaces[0]!.sessions[0]!;
  const questions = structuredClone(questionsList.response.result.questions) as QuestionData[];
  const findings = structuredClone(findingsList.response.result.findings) as FindingData[];
  const routes = findingsList.response.result.routes;
  const discussing = { questions: [] as number[], findings: [] as number[] };

  // The server's place in the queue and routes of each finding, as its decisions change.
  function rows(): FindingData[] {
    let order = 0;
    return findings.map((finding) => {
      const open = finding.decision === null || ['fix', 'deferred'].includes(finding.decision);
      const asked = open && finding.decision !== 'fix' && !finding.deferredThisRound;
      const recommended = open ? (finding.route ?? routes[0]!) : null;
      return {
        ...finding,
        order: asked ? ++order : null,
        recommendedRoute: recommended,
        routeOptions: recommended
          ? [...new Set([recommended, ...routes]), 'ignore'].map((route) => ({
              route,
              ...(route === 'in main' ? { label: 'in this session' } : {}),
              decision: route === 'send back' ? 'sent' : route === 'ignore' ? 'ignored' : 'fixed',
            }))
          : [],
      };
    });
  }

  const plan = agentView(PLAN, 'plan', 'answer', 'answer');
  Object.assign(plan, {
    runTag: 'cc·fork·opus·medium',
    runLabel: 'claude·fork·opus·medium',
    contextTokens: 312_000,
    compactions: 3,
    compactionsText: 'compacted 3 times',
  });
  const review = agentView(REVIEW, 'review', 'review', 'triage');
  review.target = IMPLEMENT;
  const implement = agentView(IMPLEMENT, 'implement', 'running', 'running');
  Object.assign(implement, {
    runTag: 'cc·fork·opus·medium',
    runLabel: 'claude·fork·opus·medium',
    contextTokens: 340_000,
    compactions: 1,
    compactionsText: 'compacted once',
    contextHint: 'Context nearly full: the scope may be too wide, consider splitting it',
  });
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
    raw: {},
    question: {
      questions: [
        {
          text: 'Which cache store for the sessions?',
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
      findings: rows(),
      toDecide,
      toRoute,
      deferred,
      sent: sent.map((finding) => finding.n),
      outcome,
      launched: [],
      proposals: [],
      planned: [],
      askedMain: findings.some((finding) => finding.decision === 'fixed'),
      ...(note ? { note } : {}),
    };
  }

  function agentNamed(name: unknown): AgentView {
    const found = session.agents.find((agent) => agent.name === name);
    if (!found) throw new Error(`No agent ${String(name)}`);
    return found;
  }

  function option(
    type: NextOptionData['type'],
    label: string,
    extra: Partial<NextOptionData> = {},
  ): NextOptionData {
    return { type, label, recommended: false, ...extra };
  }

  // What the server lists for each fixture agent, the recommended one first.
  function optionsOf(agent: AgentView): NextOptionData[] {
    const list: NextOptionData[] = [];
    switch (agent.name) {
      case PLAN:
        if (questions.some((question) => question.answer === null)) {
          list.push(option('answer', 'Answer the questions'));
        }
        list.push(
          option('promote', 'Implement next', { kind: 'implement' }),
          option('close', 'Close'),
        );
        break;
      case REVIEW:
        list.push(option('triage', 'Triage the findings'));
        break;
      case BLOCKED:
        list.push(option('resume', 'Resume'), option('close', 'Close'));
        break;
      default:
        list.push(
          option('inject', 'Inject'),
          option('summarize', 'Inject and summarize'),
          option('promote', 'Plan next', { kind: 'plan' }),
          option('promote', 'Implement next', { kind: 'implement' }),
          option('close', 'Close'),
        );
    }
    list.push(option('later', 'Later'));
    return list.map((item, index) => ({ ...item, recommended: index === 0 }));
  }

  function summary(agent: AgentView): ReportSummaryData {
    const base = {
      agent,
      reportPath: agent.reportPath ?? `${REPORTS}/${agent.name}.md`,
      options: optionsOf(agent),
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

  const threads: Thread[] = [];

  function next(params: Record<string, unknown>) {
    const agent = agentNamed(params.agent);
    const picked = params.option as NextOptionData;
    const offered = optionsOf(agent).find(
      (item) => item.type === picked.type && item.kind === picked.kind,
    );
    if (!offered) throw new Error(`${picked.type} is not one of the options offered now`);
    switch (picked.type) {
      case 'answer':
        return { done: `${agent.name} has questions for you.`, open: 'questions' as const };
      case 'triage':
        return { done: `${agent.name} has findings for you to triage.`, open: 'triage' as const };
      case 'later':
        return { done: `${agent.name} put off.` };
      case 'resume':
        moved(agent, 'running', 'running');
        return { done: `${agent.name} resumes.` };
      case 'inject':
      case 'summarize': {
        const lines = summary(agent).report?.forMain.length ?? 0;
        moved(agent, 'closed', 'closed');
        return { done: `${agent.name} injected (${lines} line${lines === 1 ? '' : 's'}).` };
      }
      case 'promote': {
        agent.promotedFrom = agent.kind;
        agent.kind = String(picked.kind);
        agent.abbr = agent.kind.slice(0, 2);
        moved(agent, 'running', 'running');
        return { done: `${agent.name} continues as ${agent.kind} (fork).` };
      }
      default:
        moved(agent, 'closed', 'closed');
        return { done: `${agent.name} closed.` };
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

  const plans = new Map<string, { version: number; content: string }>();
  const planOf = (agent: string) =>
    plans.get(agent) ?? { version: 1, content: '## Plan\n\n1. Cache the products.' };

  return (method: string, params: Record<string, unknown>): unknown => {
    switch (method) {
      case 'plan.show': {
        const plan = planOf(String(params.agent));
        return {
          version: plan.version,
          author: 'agent',
          content: plan.content,
          frozen: false,
          versions: [{ n: plan.version, author: 'agent', at: '2026-01-01T09:00:00.000Z' }],
        };
      }
      case 'plan.save': {
        const agent = String(params.agent);
        const plan = planOf(agent);
        if (params.base !== plan.version) {
          throw new RucherError(
            'PLAN_CHANGED',
            `The plan changed: it is now at version ${plan.version}`,
            undefined,
            { version: plan.version, content: plan.content },
          );
        }
        const next = { version: plan.version + 1, content: String(params.content) };
        plans.set(agent, next);
        return { version: next.version };
      }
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
          sources: { harness: "the agent's", model: "the agent's", effort: null },
        };
      }
      case 'agent.modify':
        return { agent: moved(agentNamed(params.agent), 'running', 'running') };
      case 'agent.next':
        return next(params);
      case 'discussion.open': {
        const item = params.item as Thread['item'];
        const n = Number(params.n);
        const known = threads.find((thread) => thread.item === item && thread.n === n);
        const thread: Thread = known ?? {
          id: threads.length + 1,
          agent: String(params.agent),
          item,
          n,
          total: item === 'question' ? questions.length : findings.length,
          openedAt: new Date().toISOString(),
          proposal: null,
        };
        if (!known) threads.push(thread);
        (item === 'question' ? discussing.questions : discussing.findings).push(n);
        return { thread };
      }
      case 'discussion.list':
        return { threads };
      case 'discussion.settle': {
        const thread = threads.find((item) => item.id === params.thread);
        if (!thread) throw new Error(`No thread ${String(params.thread)}`);
        const { item, n, proposal } = thread;
        const accepted = params.settle === 'accept' ? proposal : null;
        threads.splice(threads.indexOf(thread), 1);
        if (item === 'question') {
          const reply = accepted && 'answer' in accepted ? accepted.answer : 'later';
          const { agent } = answer({ answers: [{ n, answer: reply }] });
          return { agent, launched: [], proposals: [], planned: [], askedMain: false };
        }
        const decision = accepted && 'decision' in accepted ? accepted.decision : 'deferred';
        const { agent } = decide({ decisions: [{ n, decision }] });
        return { agent, launched: [], proposals: [], planned: [], askedMain: false };
      }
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
          findings: rows(),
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
