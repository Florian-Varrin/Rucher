import type { MethodResult } from '@rucher/protocol';

type Snapshot = MethodResult<'state.snapshot'>;
type View = Snapshot['workspaces'][number]['sessions'][number];
type Item = View['pending'][number];

const JOB = { id: 1, title: 'Product cache' };

const TYPES: Record<string, Item['type']> = {
  answer: 'question',
  review: 'report',
  apply: 'apply',
  test: 'commit',
  blocked: 'blocked',
};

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
    options: [],
    freeText: null,
    detail: null,
    at: '2026-01-01T09:00:00.000Z',
  };
}

// What the server computes from a session's permissions, waiting agents and proposals.
export function withPending(view: View, runners: Snapshot['runners']): View {
  const pending = [
    ...(runners ?? [])
      .filter((runner) => runner.session === view.id)
      .flatMap((runner) =>
        runner.permissions.map((permission) =>
          item(
            `permission:${permission.id}`,
            permission.question ? 'session-question' : 'permission',
            runner.agent ?? null,
            `${runner.agent ?? view.name} asks to use ${permission.tool}`,
          ),
        ),
      ),
    ...view.waiting
      .filter((agent) => !agent.blocked && agent.status !== 'running')
      .map((agent) =>
        item(
          `agent:${agent.id}`,
          TYPES[agent.status] ?? 'report',
          agent.name,
          `${agent.name} · ${agent.actionText ?? agent.status}`,
        ),
      ),
    ...view.proposals
      .filter((proposal) => proposal.status === 'ready')
      .map((proposal) =>
        item(`proposal:${proposal.id}`, 'proposal', null, `Launch ${proposal.label}`),
      ),
  ];
  const agents = view.agents.map((agent) => agent.name);
  return {
    ...view,
    pending,
    waitingCount: pending.length,
    jobs: agents.length
      ? [{ ...JOB, owner: 'session' as const, state: 'open' as const, agents, finished: [] }]
      : [],
  };
}
