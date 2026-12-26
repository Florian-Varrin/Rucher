import type { Agent, Job, StoredJobMove } from '@rucher/carnet';
import type { JobBlock } from '@rucher/protocol';
import {
  jobBlockEarlier,
  jobBlockHead,
  jobBlockStepTitle,
  jobEventText,
  jobMovesTitle,
} from '@rucher/render';
import type { Carnet } from './carnet.ts';

// What a block says of a long answer.
const ANSWER_MAX = 120;
const BLOCK_LINES = 100;

// A job of one agent shows as its agent's lines.
const hasBlock = (job: Job, steps: number, agents: readonly Agent[]): boolean =>
  steps > 1 ||
  (steps === 1 && agents.some((agent) => agent.job === job.id && agent.role === 'orchestrator'));

function blockOf(
  carnet: Carnet,
  session: string,
  job: Job,
  moves: readonly StoredJobMove[],
  agents: readonly Agent[],
): JobBlock | undefined {
  const views = carnet.steps.views(session, job.id);
  if (!hasBlock(job, views.length, agents)) return undefined;
  const titles = new Map(views.map(({ step }) => [step.id, step.title]));
  const groups = new Map<string, JobBlock['groups'][number]>();
  for (const { step, id, text, at } of moves.slice(-BLOCK_LINES)) {
    const key = step ?? '';
    let group = groups.get(key);
    if (!group) {
      const title = step ? jobBlockStepTitle(step, titles.get(step)) : jobMovesTitle;
      groups.set(key, (group = { key, title, lines: [] }));
    }
    group.lines.push({ id, text, at });
  }
  const { done, total } = carnet.jobs.progress(job.id, views, agents);
  const earlier = moves.length - BLOCK_LINES;
  return {
    head: jobBlockHead({
      last: moves.at(-1)?.text,
      done,
      total,
      ended: job.state === 'closed' || done === total,
    }),
    groups: [...groups.values()],
    ...(earlier > 0 ? { earlier: jobBlockEarlier(earlier) } : {}),
    ...(job.summary === null ? {} : { summary: job.summary }),
  };
}

/**
 * The blocks of a session's jobs, all of them unless `only` names some. A job with no stored move
 * has none: its agents' lines say what happened.
 */
export function jobBlocks(
  carnet: Carnet,
  session: string,
  only?: ReadonlySet<number>,
): Map<number, JobBlock> {
  const moves = new Map<number, StoredJobMove[]>();
  for (const move of carnet.jobs.moves(session)) {
    const own = moves.get(move.job);
    if (own) own.push(move);
    else moves.set(move.job, [move]);
  }
  const agents = carnet.agents.list(session, { includeClosed: true });
  const blocks = new Map<number, JobBlock>();
  for (const job of carnet.jobs.list(session)) {
    const own = moves.get(job.id);
    if (!own || (only && !only.has(job.id))) continue;
    const block = blockOf(carnet, session, job, own, agents);
    if (block) blocks.set(job.id, block);
  }
  return blocks;
}

/** One line in the block of an orchestrator's job for what it just answered. */
export function noteAnswer(
  carnet: Carnet,
  session: string,
  agent: number,
  answer: string,
): StoredJobMove | undefined {
  const lead = carnet.agents.byId(agent);
  const line = answer.trim().split('\n')[0]?.trim();
  if (!lead || lead.job === null || !line) return undefined;
  const short = line.length > ANSWER_MAX ? `${line.slice(0, ANSWER_MAX - 1)}…` : line;
  return carnet.jobs.move(session, {
    job: lead.job,
    agent: lead.name,
    text: jobEventText({ what: 'answered', agent: lead.name, answer: short }),
  });
}
