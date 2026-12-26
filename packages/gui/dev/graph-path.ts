import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { connectOrSpawn } from '@rucher/protocol/node';
import { callTool, type ScriptOptions, type Stage, type Step } from './harness.ts';
import { REPOS, WORKSPACE } from './seed.ts';

// The scripted side of `graph-keys.ts`: a plan of five steps on three waves, then agents and an
// orchestrator that each do what the next `do/<actor>.<n>.json` says.

const step = (id: string, title: string, goal: string, fields: string) =>
  `  - id: ${id}
    title: ${title}
    ${fields}
    brief: { goal: ${goal}, why: Carts never expire, done: It works }`;

export const PLAN = `## Understanding

Carts never expire.

## Plan

\`\`\`yaml
steps:
${step('s1', 'Cart store', 'Keep carts in a store', 'kind: implement\n    repos: [shop-api]')}
${step('s2', 'Cart page', 'Show the cart page', 'kind: implement\n    repos: [shop-web]')}
${step('r1', 'Store review', 'Review the cart store', 'kind: review\n    target: s1\n    repos: [shop-api]\n    loop: { back: s1, rounds: 2 }')}
${step('s3', 'Expiry banner', 'Warn before a cart expires', 'kind: implement\n    deps: [s1, s2]\n    repos: [shop-web]')}
${step('v1', 'Cart check', 'Check the carts end to end', 'kind: verify\n    deps: [s3]\n    repos: [shop-api]')}
\`\`\`
`;

const ACTORS: Record<string, string> = {
  'Keep carts in a store': 's1',
  'Show the cart page': 's2',
  'Review the cart store': 'r1',
  'Warn before a cart expires': 's3',
  'Check the carts end to end': 'v1',
};

interface Command {
  calls?: { tool: string; args: object }[];
  // A file the agent changes in its worktree.
  write?: string;
  // Hands in, with what `agent_done` takes besides the report.
  done?: object;
  report?: string;
}

const LEAD_SLOTS = 40;

export function graphScript(root: string): NonNullable<ScriptOptions['script']> {
  const taken = new Map<string, number>();
  const path = (actor: string, n: number, type: string) =>
    join(root, 'do', `${actor}.${n}.${type}`);

  async function run(actor: string, stage: Stage, n: number): Promise<void> {
    taken.set(actor, n);
    const command = JSON.parse(readFileSync(path(actor, n, 'json'), 'utf8')) as Command;
    const from = Date.now();
    const replies: string[] = [];
    if (command.write) {
      writeFileSync(join(stage.opts.cwd, command.write), `export const at = '${actor}.${n}';\n`);
    }
    for (const { tool, args } of command.calls ?? []) {
      replies.push(await callTool(stage.opts, tool, args));
    }
    if (command.done) {
      const report = join(root, 'do', `${actor}.${n}.md`);
      writeFileSync(
        report,
        command.report ??
          `## Done\n\n- ${actor} ${n}\n\n## Commit message\n\nDo ${actor}, round ${n}\n`,
      );
      replies.push(
        await callTool(stage.opts, 'agent_done', {
          name: stage.agent,
          report_path: report,
          ...command.done,
        }),
      );
    }
    writeFileSync(path(actor, n, 'out'), JSON.stringify({ from, replies }));
  }

  return (said, stage) => {
    if (!stage.opts.agent) return undefined;
    mkdirSync(join(root, 'do'), { recursive: true });
    const brief = stage.transcript[0]?.text ?? '';
    const lead = brief.includes('the orchestrator of job');
    const actor = lead
      ? 'lead'
      : brief.includes('Plan the cart expiry')
        ? 'plan'
        : Object.entries(ACTORS).find(([goal]) => brief.includes(goal))?.[1];
    if (!actor) return undefined;
    appendFileSync(join(root, 'do', 'said.jsonl'), `${JSON.stringify({ actor, said })}\n`);
    const { model, effort } = stage.opts;
    appendFileSync(
      join(root, 'do', 'started.jsonl'),
      `${JSON.stringify({ actor, agent: stage.agent, model, effort })}\n`,
    );
    const id = randomUUID();
    const end = stage.reply(id, 'Done.', 40_000, 200_000);
    // Its first turn has nothing to do: the next ones run its commands.
    if (lead && stage.transcript.length === 1 && !said.startsWith('<rucher-wake')) return end;
    const first = (taken.get(actor) ?? 0) + 1;
    const slots = Array.from({ length: lead ? LEAD_SLOTS : 1 }, (_, at) => first + at);
    const started: Step = {
      wait: 0,
      event: { type: 'run', model: model ?? 'scripted', effort: effort ?? 'medium' },
    };
    return [
      started,
      ...slots.flatMap((n): Step[] => [
        stage.until(path(actor, n, 'json')),
        { wait: 0, run: () => run(actor, stage, n) },
      ]),
      ...end,
    ];
  };
}

export async function seedGraph(socketPath: string, root: string): Promise<void> {
  mkdirSync(dirname(join(root, 'do', 'plan.1.json')), { recursive: true });
  writeFileSync(
    join(root, 'do', 'plan.1.json'),
    JSON.stringify({ done: {}, report: PLAN } satisfies Command),
  );
  // The server's throwaway home holds no git identity.
  for (const repo of REPOS) {
    for (const [key, value] of [
      ['user.name', 'seed'],
      ['user.email', 'seed@rucher'],
      ['commit.gpgsign', 'false'],
    ]) {
      execFileSync('git', ['-C', join(root, 'repos', repo), 'config', key!, value!]);
    }
  }
  const client = await connectOrSpawn({ socketPath, clientInfo: { name: 'gui-dev-seed' } });
  try {
    const { session } = await client.request('session.create', {
      workspace: WORKSPACE,
      name: 'carts',
      kind: 'active',
    });
    await client.request('agent.create', {
      session: session.id,
      name: 'cart',
      task: 'Plan the cart expiry',
      kind: 'plan',
      mode: 'cold',
      mission: 'Plan the cart expiry.',
    });
  } finally {
    await new Promise<void>((resolve) => {
      client.onClose(() => resolve());
      client.close();
    });
  }
}
