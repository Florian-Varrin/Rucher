import { WORKSPACE_PROVIDER } from './domains.ts';
import { sessionAgents } from './read-cache.ts';
import {
  type Agent,
  deliverablesOf,
  type DecisionInput,
  type Finding,
  type FindingInput,
  isOpen,
  isVerify,
  type JobStep,
  SEND_BACK,
  sendBackRoute,
  sentBackName,
  VERIFY_ROUNDS,
  verifyHolding,
} from '@rucher/carnet';
import { RucherError } from '@rucher/protocol';
import {
  findingsSentMessage,
  VERIFY_HELD,
  verifyHeldText,
  type VerifyHeldLine,
} from '@rucher/render';
import { step as stepAgent } from './actions/agents.ts';
import { decideAndClose } from './actions/findings.ts';
import { launchFixes } from './actions/fixes.ts';
import { type AgentEffect, runsAgents } from './agent-runtime.ts';
import { compactWhen } from './notes.ts';
import type { Carnet } from './carnet.ts';
import { copyRefusal, refuseOutsideCopy } from './data-home.ts';
import { decideGesture, gestureSetting, heldGestures, jobOwner } from './gestures.ts';
import { waitingApply } from './apply-choices.ts';
import { jobLeader } from './orchestrator.ts';
import type { SchedulerHost } from './scheduler.ts';

// Handed in nothing yet.
const AT_WORK: ReadonlySet<string> = new Set(['running', 'blocked', 'answer', 'discussing']);

const refuse = (message: string): never => {
  throw new RucherError('INVALID_DECISION', message);
};

/** The plan step a verify does, when its findings go back to the steps before it. */
export function verifyStepOf(carnet: Carnet, agent: Agent): JobStep | undefined {
  const { job, session } = agent;
  if (job === null || !isVerify(agent) || !runsAgents(carnet, session)) return undefined;
  if (!carnet.steps.planJobs(session).includes(job)) return undefined;
  return carnet.steps.list(job).find((row) => row.agentId === agent.id && !row.step.loop);
}

/** A Verify that sent findings back and left none undecided: nothing of it is the user's. */
export function allSentBack(carnet: Carnet, session: string, name: string): boolean {
  const agent = carnet.agents.list(session).findLast((one) => one.name === name);
  if (!agent || !verifyStepOf(carnet, agent)) return false;
  const findings = carnet.findings.list(session, name);
  return findings.some(({ decision }) => decision === 'sent') && !findings.some(isOpen);
}

const agentOfRow = (carnet: Carnet, row: JobStep) =>
  row.agentId === null ? undefined : carnet.agents.byId(row.agentId);

// The steps whose work a finding can go back to.
function takers(carnet: Carnet, job: number): { row: JobStep; agent: Agent }[] {
  return carnet.steps.list(job).flatMap((row) => {
    const agent = agentOfRow(carnet, row);
    return agent && !isVerify(agent) && deliverablesOf(agent).includes('changes')
      ? [{ row, agent }]
      : [];
  });
}

// By step id first: an agent continued over several steps is named for the last one.
function takerNamed(carnet: Carnet, job: number, name: string): JobStep {
  const found = takers(carnet, job);
  const taker =
    found.find(({ row }) => row.step.id === name) ??
    found.findLast(({ agent }) => agent.name === name);
  if (taker) return taker.row;
  const known = found.map(({ row, agent }) => `${row.step.id} (${agent.name})`);
  return refuse(
    `No work of step or agent ${name} in job ${job}; name one of: ${known.join(', ') || 'none'}`,
  );
}

/** One way back per implement, for the findings that name none. */
export const sendBackRoutes = (carnet: Carnet, job: number): string[] =>
  takers(carnet, job).map(({ row }) => sendBackRoute(row.step.id));

/** The routes a verify's findings may take besides its kind's, each name checked. */
export function verifyRoutes(
  carnet: Carnet,
  agent: Agent,
  findings: readonly FindingInput[],
): string[] {
  const row = verifyStepOf(carnet, agent);
  if (!row) return [];
  const named = findings.flatMap((finding) => {
    const name = sentBackName(finding.route);
    if (name === undefined) return [];
    takerNamed(carnet, row.job, name);
    return [finding.route!];
  });
  return [SEND_BACK, ...named];
}

// Whether its changes are in the checkout, by an apply or as marked by hand, and not taken back.
// An apply older than its last hand-in left out what it changed since.
function changesIn(carnet: Carnet, agent: Agent): boolean {
  if (AT_WORK.has(agent.status) || waitingApply(carnet, agent.id)) return false;
  const last = carnet.events.lastOf(agent.id, ['applied', 'committed', 'unapplied']);
  if (last) return last.type !== 'unapplied' && last.at >= (agent.doneAt ?? '');
  return carnet.applies
    .ofAgent(agent.id)
    .some(({ state }) => state === 'applied' || state === 'committed');
}

/** Whether the verify's own fixes are in the checkout, so that others can start from them. */
export function fixesIn(carnet: Carnet, agent: Agent): boolean {
  return !agent.isolatedSpace || !!agent.nothingToApply || changesIn(carnet, agent);
}

/** Refuses an agent for findings of a verify whose own fixes it would start without. */
export function refuseEarlySpawn(carnet: Carnet, session: string, review: string | number): void {
  const verify =
    typeof review === 'number' ? carnet.agents.byId(review) : carnet.agents.get(session, review);
  if (verify && verifyStepOf(carnet, verify) && !fixesIn(carnet, verify)) {
    refuse(`Apply the changes of ${verify.name} first: a new agent starts from the checkout`);
  }
}

/** Decisions on a verify's findings, those sent naming the step they go back to. */
export function verifyDecisions(
  carnet: Carnet,
  agent: Agent,
  row: JobStep,
  decisions: readonly DecisionInput[],
): DecisionInput[] {
  const findings = carnet.findings.list(agent.session, agent.name);
  return decisions.map((item) => {
    if (item.decision !== 'sent') return item;
    if (row.round >= VERIFY_ROUNDS) {
      return refuse(
        `${agent.name} has sent work back ${VERIFY_ROUNDS} times: fix finding ${item.n}, ignore it, or spawn an agent for it`,
      );
    }
    const name = item.agent ?? sentBackName(findings.find(({ n }) => n === item.n)?.route);
    if (name === undefined) {
      const known = takers(carnet, row.job).map((one) => one.row.step.id);
      return refuse(
        `Finding ${item.n} names no implement: send it with agent: one of ${known.join(', ')}`,
      );
    }
    return { ...item, agent: takerNamed(carnet, row.job, name).step.id };
  });
}

/** What the verifies of a job sent back to a step and have not checked again. */
export function sentToStep(
  carnet: Carnet,
  session: string,
  job: number,
  step: string,
): { verify: Agent; findings: Finding[] }[] {
  return carnet.agents
    .list(session, { includeClosed: true })
    .filter((agent) => agent.job === job && isVerify(agent))
    .flatMap((verify) => {
      const findings = carnet.findings
        .ofAgent(verify.id)
        .filter((one) => one.decision === 'sent' && one.deliveredAt && one.spawnName === step);
      return findings.length ? [{ verify, findings }] : [];
    });
}

// An agent continued over several steps takes what was sent to any of them.
function sentToAgent(carnet: Carnet, agent: Agent): { verify: Agent; findings: Finding[] }[] {
  const byVerify = new Map<number, { verify: Agent; findings: Finding[] }>();
  for (const row of carnet.steps.list(agent.job ?? 0)) {
    if (row.agentId !== agent.id) continue;
    for (const { verify, findings } of sentToStep(carnet, agent.session, row.job, row.step.id)) {
      const known = byVerify.get(verify.id)?.findings ?? [];
      byVerify.set(verify.id, { verify, findings: [...known, ...findings] });
    }
  }
  return [...byVerify.values()].map(({ verify, findings }) => ({
    verify,
    findings: findings.toSorted((a, b) => a.n - b.n),
  }));
}

function unreadRounds(carnet: Carnet, agent: Agent) {
  const unread = carnet.agents.untoldRounds(agent.id);
  return sentToAgent(carnet, agent).filter(({ verify }) => unread.includes(verify.id));
}

/** What an agent sent a round is told, when its server stopped before it read it. */
export function roundMessage(carnet: Carnet, agent: Agent): string | undefined {
  const messages = unreadRounds(carnet, agent).map(({ verify, findings }) =>
    findingsSentMessage(verify.name, findings),
  );
  return messages.length ? messages.join('\n\n') : undefined;
}

// What the verify named goes back by itself, as far as the user leaves triage to the job.
function sendNamed(carnet: Carnet, agent: Agent, row: JobStep): AgentEffect[] {
  if (row.round >= VERIFY_ROUNDS) return [];
  const named = carnet.findings
    .list(agent.session, agent.name)
    .filter((one) => one.decision === null && sentBackName(one.route) !== undefined);
  if (!named.length) return [];
  const { result } = decideGesture({
    act: 'send_back',
    maker: 'orchestrator',
    job: row.job,
    setting: gestureSetting(carnet, 'send_back'),
    owner: jobOwner(carnet, agent.session, row.job),
  });
  if (result !== 'run') return [];
  const decisions = named.map(({ n }) => ({ n, decision: 'sent' as const }));
  return decideAndClose(carnet, agent.session, agent.name, decisions).effects;
}

// One round: every implement gets its findings at once. The fixes of the verify are applied first:
// both a resumed agent and a new one then work on top of them.
function sendRound(carnet: Carnet, agent: Agent, row: JobStep): AgentEffect[] {
  const { session, name } = agent;
  const findings = carnet.findings.list(session, name);
  const due = findings.filter((one) => one.decision === 'sent' && one.deliveredAt === null);
  if (!due.length || findings.some(isOpen) || !fixesIn(carnet, agent)) return [];
  const steps = carnet.steps.list(row.job);
  const targets = [...new Set(due.map((one) => one.spawnName!))].map((id) => {
    const taker = steps.find(({ step }) => step.id === id)!;
    return { id, agent: agentOfRow(carnet, taker) };
  });
  for (const target of targets) {
    if (target.agent && target.agent.status !== 'closed') {
      refuseOutsideCopy(copyRefusal(carnet, target.agent));
    }
  }
  carnet.findings.deliverSent(session, name);
  carnet.steps.sentBack(session, row.job, row.step.id, row.round + 1);
  const told = new Set<number>();
  return targets.flatMap(({ id, agent: target }): AgentEffect[] => {
    // A closed implement leaves its step to a new agent, whose brief carries the findings.
    if (!target || target.status === 'closed') {
      carnet.steps.rerun(session, row.job, id);
      return [];
    }
    if (told.has(target.id)) return [];
    told.add(target.id);
    if (target.status !== 'running') {
      stepAgent(carnet, session, { name: target.name, step: 'answered', next: 'running' });
    }
    carnet.events.log(session, {
      type: 'round_sent',
      agent: target.name,
      agentId: target.id,
      payload: { verify: agent.id },
    });
    const ids = new Set(targets.filter((one) => one.agent?.id === target.id).map((one) => one.id));
    const own = due.filter((one) => ids.has(one.spawnName!));
    const compact = compactWhen(target, 'implement');
    return [
      {
        type: 'wake',
        agent: target.id,
        message: findingsSentMessage(name, own),
        ...(compact ? { compact } : {}),
      },
    ];
  });
}

// The agents the server was to launch for findings, once the fixes they start from are in. Each
// launch is allowed to whoever decided it as it would be were it asked for now.
function launchHeld(
  carnet: Carnet,
  agent: Agent,
  row: JobStep,
  host: SchedulerHost,
): AgentEffect[] {
  const { session, name } = agent;
  const deciders = carnet.agents.heldSpawns(agent.id);
  if (!deciders.size || !fixesIn(carnet, agent)) return [];
  const findings = carnet.findings.list(session, name);
  if (findings.some(isOpen)) return [];
  const owner = jobOwner(carnet, session, row.job);
  const setting = gestureSetting(carnet, 'launch');
  const gate = (numbers: readonly number[]) => {
    const by = numbers.flatMap((n) => deciders.get(n) ?? [])[0];
    if (!by) return undefined;
    const decision = decideGesture({ act: 'launch', job: row.job, owner, setting, ...by });
    return decision.result === 'run' ? undefined : decision.reason;
  };
  const fixes = launchFixes(
    carnet,
    session,
    { agent, findings, outcome: 'closed' },
    [],
    { ...host, forkUnavailable: host.forkUnavailable ?? null },
    gate,
  );
  carnet.events.log(session, { type: 'spawn_released', agent: name, agentId: agent.id });
  for (const context of fixes.contexts) carnet.mainContext.enqueue(session, context);
  return fixes.effects;
}

// Once everything sent is applied, the verify is done again, from what the checkout holds by then.
function verifyAgain(carnet: Carnet, agent: Agent, row: JobStep): AgentEffect[] {
  const { session, name } = agent;
  const findings = carnet.findings.list(session, name);
  const out = findings.filter((one) => one.decision === 'sent');
  // A new run would lose whatever else is not settled, such as a finding spawned.
  const settled = findings.every((one) =>
    ['sent', 'fixed', 'ignored'].includes(one.decision ?? ''),
  );
  if (!out.length || !settled || out.some((one) => !one.deliveredAt)) return [];
  const steps = carnet.steps.list(row.job);
  const reworked = out.every(({ spawnName, deliveredAt }) => {
    const taker = steps.find(({ step }) => step.id === spawnName);
    const target = taker && agentOfRow(carnet, taker);
    if (!target || target.pendingStatus || AT_WORK.has(target.status)) return false;
    if ((target.doneAt ?? '') <= deliveredAt!) return false;
    if (target.status === 'closed') return ['applied', 'done'].includes(taker.status);
    return target.status === 'test' || !!target.nothingToApply;
  });
  if (!reworked) return [];
  carnet.findings.decide(
    session,
    name,
    out.map(({ n }) => ({ n, decision: 'fixed' as const })),
    true,
  );
  carnet.steps.rerun(session, row.job, row.step.id);
  // Applied fixes not committed stay with their agent until they are.
  if (agent.status === 'test' || agent.status === 'closed') return [];
  carnet.agents.drop(session, name, 'verify runs again');
  return [{ type: 'close', agent: agent.id }];
}

// The agent of a spawned finding: the one linked to it, else the one of its name in the job.
function spawnedFor(carnet: Carnet, row: JobStep, session: string, finding: Finding) {
  return finding.spawnedAgent !== null
    ? carnet.agents.byId(finding.spawnedAgent)
    : carnet.agents
        .list(session, { includeClosed: true })
        .findLast((one) => one.job === row.job && one.name === finding.spawnName);
}

const workIn = (carnet: Carnet, agent: Agent) =>
  (!!agent.nothingToApply && !!agent.doneAt) || changesIn(carnet, agent);

/** Whether the launch of an agent of this name waits for the user. */
export const launchWaits = (carnet: Carnet, session: string, name: string | null): boolean =>
  carnet.launchProposals.open(session).some(({ fields }) => fields?.name === name) ||
  heldGestures(carnet, session).some(
    (held) => held.act === 'launch' && held.subjects.includes(name!),
  );

// Why nothing moves what a spawned finding waits for, if so.
function spawnStuck(carnet: Carnet, row: JobStep, verify: Agent, finding: Finding) {
  const { session } = verify;
  const { n, spawnName } = finding;
  const spawned = spawnedFor(carnet, row, session, finding);
  if (spawned) {
    if (workIn(carnet, spawned)) {
      return `The work of ${spawned.name}, spawned for finding ${n}, is in.`;
    }
    return spawned.status === 'closed'
      ? `${spawned.name}, spawned for finding ${n}, closed with nothing applied.`
      : undefined;
  }
  // A launch waits for the user by itself, and fixes not in for their apply.
  return launchWaits(carnet, session, spawnName) || !fixesIn(carnet, verify)
    ? undefined
    : `No agent was started for finding ${n}.`;
}

// Why nothing moves what a sent finding waits for, if so.
function sentStuck(carnet: Carnet, row: JobStep, verify: Agent, finding: Finding) {
  const { n, spawnName, deliveredAt } = finding;
  const taker = carnet.steps.list(row.job).find(({ step }) => step.id === spawnName);
  const target = taker && agentOfRow(carnet, taker);
  if (!deliveredAt) {
    const open = target && target.status !== 'closed' && fixesIn(carnet, verify);
    const refusal = open ? copyRefusal(carnet, target) : undefined;
    return refusal ? `Finding ${n} cannot go back to ${target!.name}: ${refusal}` : undefined;
  }
  // A step given up with no agent: the new one could not start.
  if (!target) {
    return taker?.status === 'blocked'
      ? `Step ${taker.step.id}, sent finding ${n}, is blocked.`
      : undefined;
  }
  if (target.status !== 'closed') return undefined;
  const handed = (target.doneAt ?? '') > deliveredAt;
  if (handed && ['applied', 'done'].includes(taker.status)) return undefined;
  return `${target.name} closed without its rework for finding ${n} applied.`;
}

export interface HeldVerify {
  job: number;
  step: string;
  agent: Agent;
  // Those nothing moves: another still under rework goes on.
  findings: number[];
  why: string[];
}

/** A verify nothing moves any more, and why: everything it says is read from Carnet. */
export function heldVerify(carnet: Carnet, agent: Agent): HeldVerify | undefined {
  const row = verifyStepOf(carnet, agent);
  if (!row || row.status === 'skipped' || agent.pendingStatus || AT_WORK.has(agent.status)) {
    return undefined;
  }
  if (carnet.steps.held(agent.session, row.job)) return undefined;
  const findings = carnet.findings.list(agent.session, agent.name);
  // A finding to triage waits by itself.
  if (findings.some(isOpen)) return undefined;
  const stuck = findings.flatMap((finding) => {
    const why =
      finding.decision === 'spawned'
        ? spawnStuck(carnet, row, agent, finding)
        : finding.decision === 'sent'
          ? sentStuck(carnet, row, agent, finding)
          : undefined;
    return why ? [{ n: finding.n, why }] : [];
  });
  if (!stuck.length) return undefined;
  return {
    job: row.job,
    step: row.step.id,
    agent,
    findings: stuck.map(({ n }) => n),
    why: [...new Set(stuck.map(({ why }) => why))],
  };
}

export function heldVerifies(carnet: Carnet, session: string, job: number): HeldVerify[] {
  const agents = sessionAgents(carnet, session);
  return carnet.steps.list(job).flatMap(({ agentId }) => {
    const agent = agents.find((one) => one.id === agentId);
    return agent ? (heldVerify(carnet, agent) ?? []) : [];
  });
}

// Whoever leads the job hears each reason once: nothing else would move the verify.
function tellHeld(carnet: Carnet, held: HeldVerify): AgentEffect[] {
  const { job, agent, findings, why } = held;
  const { session, name, id } = agent;
  const key = `${id} ${why.join(' ')}`;
  const told = carnet.mainContext
    .list(session, { kinds: [VERIFY_HELD] })
    .some((item) =>
      WORKSPACE_PROVIDER.sameRefusal(carnet, session, (item.data as VerifyHeldLine).key, key),
    );
  if (told) return [];
  const line = carnet.mainContext.enqueue(session, {
    kind: VERIFY_HELD,
    data: { job, agent: name, key, text: verifyHeldText(name, why, findings) },
  });
  return [{ type: 'held', agent: id, line: line.id }];
}

const MOVES = [sendNamed, sendRound, launchHeld, verifyAgain];

function advanceStep(carnet: Carnet, agentId: number, host: SchedulerHost): AgentEffect[] {
  const effects: AgentEffect[] = [];
  for (const move of MOVES) {
    // Each move reads what the one before wrote.
    const agent = carnet.agents.byId(agentId);
    if (!agent || agent.pendingStatus || AT_WORK.has(agent.status)) break;
    const row = verifyStepOf(carnet, agent);
    if (!row || row.status === 'skipped') break;
    effects.push(...move(carnet, agent, row, host));
  }
  return effects;
}

/**
 * Takes each round of the session's verifies as far as it goes, one write per verify, so that one
 * refused leaves the others. All of it is read from Carnet, so a server stopped anywhere picks it up
 * again, with nothing sent twice.
 */
export function advanceVerifyRounds(
  carnet: Carnet,
  session: string,
  host: SchedulerHost,
  log: (line: string) => void,
): AgentEffect[] {
  return carnet.steps.planJobs(session).flatMap((job) => {
    // A stopped job sends nothing until it is resumed.
    if (carnet.steps.held(session, job)) return [];
    return carnet.steps.list(job).flatMap(({ step, agentId }): AgentEffect[] => {
      const agent = agentId === null ? undefined : carnet.agents.byId(agentId);
      if (!agent || !verifyStepOf(carnet, agent)) return [];
      let effects: AgentEffect[] = [];
      let refusal: string | undefined;
      try {
        effects = carnet.atomically(() => advanceStep(carnet, agent.id, host));
      } catch (error) {
        refusal = (error as Error).message;
        log(`verify round of step ${step.id}, job ${job}: ${refusal}`);
      }
      const now = carnet.agents.byId(agent.id)!;
      const known = heldVerify(carnet, now);
      const held =
        known ??
        (refusal === undefined
          ? undefined
          : {
              job,
              step: step.id,
              agent: now,
              findings: verifyHolding(carnet.findings.ofAgent(now.id), now.doneAt),
              why: [refusal],
            });
      // A leader at work may be settling it: it is told once its turn is over, if still held.
      const lead = jobLeader(carnet, session, job);
      const busy = !!lead && !!host.atWork?.(lead.id);
      return held && !busy ? [...effects, ...tellHeld(carnet, held)] : effects;
    });
  });
}

/** A message the agent's conversation took: a round it holds is not to be sent again. */
export function noteRoundRead(carnet: Carnet, agentId: number, text: string): void {
  const agent = carnet.agents.byId(agentId);
  if (!agent || agent.job === null) return;
  for (const { verify, findings } of unreadRounds(carnet, agent)) {
    if (text.includes(findingsSentMessage(verify.name, findings))) {
      carnet.agents.toldRound(agent.session, agent, verify.id);
    }
  }
}
