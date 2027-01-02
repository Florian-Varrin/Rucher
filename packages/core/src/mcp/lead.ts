import { type Agent, sanitizeNote } from '@rucher/carnet';
import { RucherError } from '@rucher/protocol';
import { notOfJob, sessionGesture } from '@rucher/render';
import type { Carnet } from '../carnet.ts';
import { findJob } from '../jobs.ts';
import { nextAgent } from '../kinds.ts';
import type { ToolDefinition } from './tools.ts';

type Args = Record<string, unknown>;

interface Bound {
  carnet: Carnet;
  lead: Agent;
  job: number;
  refuse: (message: string) => never;
  outside: (what: string) => never;
}

// What one parameter may act on.
type Rule = (value: unknown, bound: Bound) => void;

interface ToolRules {
  params: Record<string, Rule>;
  // Fills what the call leaves out, and checks what it acts on without naming it.
  call?: (args: Args, bound: Bound) => void;
}

function found({ carnet, lead }: Bound, name: unknown): Agent | undefined {
  if (typeof name === 'number') return carnet.agents.byId(name);
  return typeof name === 'string' ? carnet.agents.get(lead.session, sanitizeNote(name)) : undefined;
}

const isSelf = (name: unknown, { lead }: Bound) =>
  typeof name === 'string' && sanitizeNote(name) === lead.name;

// Carries text or a choice: it acts on nothing.
const free: Rule = () => {};

// An unknown name is left to the tool, which says so.
const agent: Rule = (value, bound) => {
  const one = found(bound, value);
  if (!one) return;
  if (one.session !== bound.lead.session || one.job !== bound.job || one.role === 'orchestrator') {
    bound.outside(`agent ${one.name}`);
  }
};

const agents: Rule = (value, bound) => {
  for (const name of value as unknown[]) agent(name, bound);
};

const self: Rule = (value, bound) => {
  if (!isSelf(value, bound)) bound.outside(`agent ${String(value)}`);
};

const selfOrAgent: Rule = (value, bound) => {
  if (!isSelf(value, bound)) agent(value, bound);
};

// A name to create: it must not take over an agent another job has.
const newName: Rule = (value, bound) => {
  const one = found(bound, value);
  if (one && one.status !== 'closed') agent(value, bound);
};

const target: Rule = (value, bound) => {
  if (typeof value === 'string' && !/^main(:|$)/.test(value.trim())) agent(value.trim(), bound);
};

// A launch reads a step of the job before an agent of that name.
const launchTarget: Rule = (value, bound) => {
  const steps = bound.carnet.steps.list(bound.job);
  if (!steps.some(({ step }) => step.id === value)) target(value, bound);
};

const job: Rule = (value, bound) => {
  let id: number | undefined;
  try {
    id = findJob(bound.carnet, bound.lead.session, value as number | string);
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
  }
  if (id !== bound.job) bound.outside(`job ${String(value as number | string)}`);
};

// A ref and a document are the session's files; the others name an agent.
const ATTACHED: Record<string, Record<string, Rule>> = {
  ref: { id: free, lines: free },
  doc: { path: free, lines: free },
  deliverable: { agent, section: free },
  for_main: { agent },
  findings: { review: agent, n: free },
};

const attachments: Rule = (value, bound) => {
  for (const { type, ...fields } of value as ({ type: string } & Args)[]) {
    const rules = ATTACHED[type];
    if (!rules) bound.refuse(sessionGesture(bound.lead.name, bound.job, `attaching a ${type}`));
    apply(`a ${type} attachment`, rules!, fields, bound);
  }
};

const decisions: Rule = (value, bound) => {
  for (const one of value as Args[]) {
    apply(
      'a decision',
      { n: free, decision: free, reason: free, agent: newName, kind: free },
      one,
      bound,
    );
  }
};

// The server makes and takes back the spaces: a path would pick another's.
const noPath: Rule = (value, bound) => {
  if (typeof value !== 'boolean') bound.outside(`folder ${String(value)}`);
};

function apply(tool: string, rules: Record<string, Rule>, args: Args, bound: Bound): void {
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;
    const rule = Object.hasOwn(rules, key) ? rules[key] : undefined;
    if (!rule) bound.refuse(sessionGesture(bound.lead.name, bound.job, `${tool} with ${key}`));
    rule!(value, bound);
  }
}

const named = (args: Args, { refuse, job: id }: Bound) => {
  if (args.name === undefined) refuse(`Name the agent of job ${id}`);
};

// A gesture on a review also acts on the agent it reviews.
const namedAndReviewed = (args: Args, bound: Bound) => {
  named(args, bound);
  target(found(bound, args.name)?.target ?? undefined, bound);
};

const inJob = (args: Args, bound: Bound) => {
  args.job ??= bound.job;
};

// Where a job delivers is the session's to set.
const sessionOnly: Rule = (_value, bound) => {
  bound.refuse(sessionGesture(bound.lead.name, bound.job, 'setting a destination'));
};

const launched: Record<string, Rule> = {
  name: newName,
  task: free,
  kind: free,
  preset: free,
  then: free,
  target,
  job,
  mission: free,
  why: free,
  done: free,
  budget: free,
  attachments,
  deliver: free,
  model: free,
  harness: free,
  person: free,
  effort: free,
  load: free,
  level: free,
  repo: free,
  destination: sessionOnly,
};

const onAgent = (params: Record<string, Rule> = {}): ToolRules => ({
  params: { name: agent, session: free, ...params },
  call: named,
});

/** Every tool an orchestrator may call, each parameter with what it may act on. */
export const LEAD_RULES: Record<string, ToolRules> = {
  agent_create: {
    params: {
      ...launched,
      target: launchTarget,
      from: free,
      base_commit: free,
      cold: free,
      fork: free,
      isolated: noPath,
      sandbox: noPath,
      // It names a folder outside the job, and where to attach it.
      spec: (value, bound) => {
        if (value !== undefined) bound.outside('a spec folder');
      },
    },
    call: inJob,
  },
  launch_propose: { params: { ...launched, mode: free }, call: inJob },
  agent_promote: {
    params: {
      name: agent,
      kind: free,
      isolated: noPath,
      base_commit: free,
      cold: free,
      fork: free,
      mission: free,
      why: free,
      done: free,
      new_name: newName,
      target,
      deliver: free,
      repo: free,
    },
    call: namedAndReviewed,
  },
  agent_step: {
    params: {
      name: agent,
      step: free,
      commit: free,
      link: free,
      note: free,
      next: free,
      after: agent,
      words: free,
    },
    call: (args, bound) => (args.step === 'sent_back' ? namedAndReviewed : named)(args, bound),
  },
  review_decide: {
    params: { name: agent, decisions, override: free },
    call: (args, bound) => {
      const onTarget = (args.decisions as Args[]).some(
        ({ decision }) => decision === 'sent' || decision === 'promoted',
      );
      (onTarget ? namedAndReviewed : named)(args, bound);
    },
  },
  review_findings: onAgent({ all: free }),
  agent_report: {
    ...onAgent(),
    // It takes the start of a name: what it resolves to is what is checked.
    call: (args, bound) => {
      named(args, bound);
      args.name = nextAgent(bound.carnet, bound.lead.session, args.name as string);
    },
  },
  agent_questions: onAgent(),
  agent_answer: onAgent({ answers: free }),
  agent_inject: onAgent({ section: free, full: free, echo: free }),
  agent_modify: onAgent({ text: free }),
  agent_drop: onAgent({ reason: free }),
  agent_compact: onAgent({ focus: free }),
  plan_save: onAgent({ content: free, base: free }),
  agent_apply: { params: { agents, unapply: free, words: free } },
  unblock: {
    params: { name: agent, job, step: free, choice: free, feedback: free, words: free },
    call: (args, bound) => {
      if (args.name === undefined) inJob(args, bound);
    },
  },
  agent_commit: onAgent({ words: free }),
  agent_interrupt: {
    params: { name: agent, job },
    call: (args, bound) => {
      if (args.name === undefined) inJob(args, bound);
    },
  },
  agent_resume: {
    params: { names: agents },
    call: (args, { carnet, lead, job: id, refuse }) => {
      if ((args.names as string[] | undefined)?.length) return;
      const stopped = carnet.agents
        .list(lead.session)
        .filter((one) => one.job === id && one.id !== lead.id && one.stopped)
        .map((one) => one.name);
      if (!stopped.length) refuse(`No agent of job ${id} is stopped`);
      args.names = stopped;
    },
  },
  agent_update: {
    params: {
      name: selfOrAgent,
      status: free,
      note: free,
      blocked_on: agent,
      pass_up: free,
      pick: free,
    },
    call: (args, bound) => {
      if (!isSelf(args.name, bound)) return;
      if ((args.status !== undefined && args.status !== 'running') || args.blocked_on != null) {
        bound.refuse(
          `${bound.lead.name} leads a job: it never waits on anyone, pass up what you cannot decide`,
        );
      }
    },
  },
  agent_brief: { params: { name: self } },
  agent_list: { params: { kind: free, session: free } },
  log_read: { params: { limit: free, session: free } },
  log_event: {
    params: { type: free, agent: selfOrAgent, commit: free, link: free, note: free },
    call: (args, { lead }) => {
      args.agent ??= lead.name;
    },
  },
  spec_read: {
    params: { ref: free, search: free, agent: selfOrAgent, folder: free, index: free, part: free },
    // What it reads is noted as its own.
    call: (args, { lead }) => {
      args.agent ??= lead.name;
    },
  },
  ref_list: { params: { name: selfOrAgent } },
  ref_add: { params: { path: free, name: agent }, call: named },
  job_rename: { params: { job, title: free }, call: inJob },
  job_done: { params: { job, summary: free, commit: free, words: free }, call: inJob },
};

/**
 * Keeps a call of a job's orchestrator within its job, filling what it leaves out. A tool or a
 * parameter no rule here lets through is refused.
 */
export function bindLead(carnet: Carnet, lead: Agent, tool: ToolDefinition, args: Args): void {
  const id = lead.job!;
  const refuse = (message: string): never => {
    throw new RucherError('AGENT_BOUND', message);
  };
  const bound: Bound = {
    carnet,
    lead,
    job: id,
    refuse,
    outside: (what) => refuse(notOfJob(lead.name, id, what)),
  };
  const rules = Object.hasOwn(LEAD_RULES, tool.name) ? LEAD_RULES[tool.name] : undefined;
  if (!rules) refuse(sessionGesture(lead.name, id, tool.name));
  rules!.call?.(args, bound);
  apply(tool.name, rules!.params, args, bound);
}
