import type { MethodResult } from '@rucher/protocol';

type Snapshot = MethodResult<'state.snapshot'>;
type View = Snapshot['workspaces'][number]['sessions'][number];
type Item = View['pending'][number];
type Entry = NonNullable<View['entries']>[number];

const JOB = { id: 1, title: 'Product cache' };

const TYPES: Record<string, Item['type']> = {
  answer: 'question',
  review: 'report',
  apply: 'apply',
  test: 'commit',
  blocked: 'blocked',
};

function option(id: string, label: string, role: Item['options'][number]['role'] = 'act') {
  const effect = { type: role === 'act' || role === 'close' ? 'leaves' : 'stays' } as const;
  return { id, label, recommended: false, role, turn: false, ask: [], effect };
}

function item(id: string, type: Item['type'], agent: string | null, title: string): Item {
  return {
    id,
    type,
    author: agent ? 'agent' : 'session',
    agent,
    job: agent ? JOB : null,
    title,
    text: title,
    note: null,
    options:
      type === 'permission'
        ? [option('allow', 'Allow once'), option('deny', 'Deny')]
        : type === 'session-question'
          ? []
          : [option('close', 'Close'), option('later', 'Later', 'later')],
    freeText: type === 'permission' ? 'Deny, and say why' : null,
    ...(type === 'permission' ? { freeTextEffect: { type: 'leaves' as const } } : {}),
    detail: null,
    at: '2026-01-01T09:00:00.000Z',
  };
}

// A review with findings waits once for each.
function findingItems(agent: View['agents'][number]): Item[] {
  const total = agent.detail.findings?.pending ?? 0;
  return Array.from({ length: total }, (_, index) => ({
    ...item(
      `finding:${agent.id}:${index + 1}`,
      'finding',
      agent.name,
      `${agent.name} · finding ${index + 1} of ${total}`,
    ),
    detail: { type: 'triage' as const, agent: agent.name },
  }));
}

export function entriesOf(items: readonly Item[], agents: View['agents']): Entry[] {
  const groups = new Map<string, Item[]>();
  for (const each of items) {
    const key = each.type === 'finding' ? each.id.slice(0, each.id.lastIndexOf(':')) : each.id;
    groups.set(key, [...(groups.get(key) ?? []), each]);
  }
  return [...groups].map(([id, own]) => {
    const entry = { id, items: own.map((each) => each.id), count: own.length, blocking: 0 };
    const { type, agent } = own[0]!;
    if (type !== 'finding') return entry;
    const findings = agents.find((one) => one.name === agent)?.detail.findings;
    const blocking = Math.min(findings?.blocking ?? 0, own.length);
    const words = `${own.length} finding${own.length === 1 ? '' : 's'}`;
    return { ...entry, blocking, what: blocking ? `${words}, ${blocking} blocking` : words };
  });
}

// What the server computes from a session's permissions, waiting agents and proposals.
export function withPending(view: View, runners: Snapshot['runners']): View {
  const pending = [
    ...(runners ?? [])
      .filter((runner) => runner.session === view.id)
      .flatMap((runner) =>
        runner.permissions.map((permission) => ({
          ...item(
            `permission:${permission.id}`,
            permission.question ? 'session-question' : 'permission',
            runner.agent ?? null,
            `${runner.agent ?? view.name} asks to use ${permission.tool}`,
          ),
          text: permission.line,
          ...(permission.question
            ? {
                question: permission.question,
                options: [
                  ...(permission.question.questions[0]?.options.map((each) =>
                    option(each.label, each.label),
                  ) ?? []),
                  option('skip', 'Skip', 'close'),
                ],
                freeText: 'Something else',
                freeTextEffect: { type: 'leaves' as const },
              }
            : {
                detail: { type: 'raw' as const, text: JSON.stringify(permission.raw, null, 2) },
              }),
        })),
      ),
    ...view.waiting
      .filter((agent) => !agent.blocked && agent.status !== 'running')
      .flatMap((agent) =>
        agent.action === 'triage' && agent.detail.findings?.pending
          ? findingItems(agent)
          : [
              item(
                `agent:${agent.id}`,
                TYPES[agent.status] ?? 'report',
                agent.name,
                `${agent.name} · ${agent.actionText ?? agent.status}`,
              ),
            ],
      ),
    ...view.proposals
      .filter((proposal) => proposal.status === 'ready')
      .map((proposal) => {
        const listed = item(
          `proposal:${proposal.id}`,
          'proposal',
          null,
          `Launch ${proposal.label}`,
        );
        const options = [
          {
            ...option('launch', 'Launch'),
            recommended: true,
            effect: { type: 'works' as const, text: 'Starting…' },
          },
          option('edit', 'Edit', 'edit'),
          option('dismiss', 'Dismiss', 'close'),
          option('later', 'Later', 'later'),
        ];
        return { ...listed, options };
      }),
  ];
  const agents = view.agents.map((agent) => agent.name);
  const entries = entriesOf(pending, view.agents);
  return {
    ...view,
    pending,
    entries,
    waitingCount: entries.length,
    jobs: agents.length
      ? [{ ...JOB, owner: 'session' as const, state: 'open' as const, agents, finished: [] }]
      : [],
  };
}
