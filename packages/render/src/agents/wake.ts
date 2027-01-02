import type { Finding } from '@rucher/carnet';
import { leadWakeLabel } from './orchestrator.ts';
import { LIMIT_GO_ON } from './pending.ts';
import { ENVIRONMENT_RULE } from './texts.ts';

// What the server sends an agent it runs, where an interactive main would send it a message.

const article = (kind: string) => (/^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`);

export interface AgentLaunchInput {
  name: string;
  kind: string;
  task: string | null;
  reportPath: string;
  rules: string;
}

/** A fork's first message: it already holds the conversation, so its brief stays a tool call away. */
export function forkLaunchMessage(input: AgentLaunchInput): string {
  return [
    `You are agent \`${input.name}\`, ${article(input.kind)} agent of this session.`,
    ...(input.task ? [`Task: ${input.task}`] : []),
    'Your contract and brief: `agent_brief` with your name. Read it before anything else.',
    `Your report: ${input.reportPath}`,
    '',
    input.rules,
  ].join('\n');
}

/** A cold agent's first message: its brief, so it starts without a round trip. */
export function coldLaunchMessage(input: Omit<AgentLaunchInput, 'rules'>, brief: string): string {
  return [
    `You are agent \`${input.name}\`, ${article(input.kind)} agent.`,
    `Your report: ${input.reportPath}`,
    '',
    brief,
  ].join('\n');
}

/** The system prompt addition of an agent the server starts cold. */
export function coldSystemAppend(input: {
  kind: string;
  contract: string | undefined;
  rules: string;
}): string {
  const contract = input.contract ? [`Your contract (${input.kind}):`, input.contract, ''] : [];
  return [...contract, ENVIRONMENT_RULE, '', input.rules].join('\n');
}

export const ENVIRONMENT_FIXED_MESSAGE =
  'The environment is fixed: go on where you stopped, then end with `agent_done` again.';

const COMMAND_ENDED = /^Your background command `[\s\S]*` ended /;

/** What the agent is told when a heavy command it left in the background ended. */
export function commandEndedText(input: {
  command: string;
  exitCode: number | null;
  // It started under an earlier server.
  recovered: boolean;
}): string {
  const { command, exitCode, recovered } = input;
  if (exitCode === null && recovered) {
    return `Your background command \`${command}\` ended without a return code: a restart of Rucher's server probably cut it, so do not count it as done. If you still need its result, run it again with \`rucher run\`. Then go on with your task.`;
  }
  const how = exitCode === null ? 'ended without a return code' : `ended with code ${exitCode}`;
  return `Your background command \`${command}\` ${how}. Its output is where the call that started it said. Go on with your task.`;
}

/** What `agent_done` answers once while heavy commands of the agent run. */
export function commandsRunningText(commands: readonly string[]): string {
  const names = commands.map((command) => `\`${command}\``).join(', ');
  const one = commands.length === 1;
  const [run, them] = one ? ['still runs', 'it'] : ['still run', 'them'];
  const wait = one ? 'when it ends' : 'when each ends';
  return `Not handed in yet: your heavy command${one ? '' : 's'} ${names} ${run}, and handing in ends ${them}. To keep ${them}, end your turn: you are told ${wait}. To hand in without ${them}, call \`agent_done\` again with the same arguments.`;
}

export const GO_ON_MESSAGE = 'Go on with your task, then end with `agent_done` again.';

/** What a loop's agent is told when the agent it sent work back to handed in again. */
export function loopAgainMessage(input: {
  kind: string;
  target: string | null;
  round: number;
  findings: boolean;
  targetReport?: string | null | undefined;
}): string {
  if (input.findings) {
    return 'Your findings were sent back and the target has finished again: review what changed since your findings, then end with `agent_done` again.';
  }
  const target = input.target ? `\`${input.target}\`` : 'Your target';
  const report = input.targetReport ? ` Its report: ${input.targetReport}.` : '';
  return `You loop as ${article(input.kind)} agent: ${target} handed in the work you sent back in round ${input.round}.${report} Check what changed against what you sent back, then end with \`agent_done\` again.`;
}

export interface LoopBackInput {
  looper: string;
  kind: string;
  round: number;
  rounds: number;
  reportPath?: string | null | undefined;
  forMain?: string | undefined;
  plan?: string | undefined;
  answers?: readonly string[] | undefined;
  // What the supervisor adds.
  text?: string | undefined;
}

/** What a loop sends the agent before it: the looper's deliverable, and what to rework. */
export function loopBackMessage(input: LoopBackInput): string {
  const section = (title: string, body: string | undefined) =>
    body ? [`${title}:`, body, ''] : [];
  return [
    `${input.looper} (${input.kind}) sends your work back, round ${input.round} of ${input.rounds}.`,
    ...(input.reportPath ? [`Its report: ${input.reportPath}`] : []),
    '',
    ...section('For the main', input.forMain),
    ...section('Plan', input.plan),
    ...section('Answers', input.answers?.join('\n')),
    ...section('The supervisor adds', input.text),
    'Rework what it asks, then end with `agent_done` again.',
  ].join('\n');
}

function planChanges(authors: readonly string[], diff: string): string[] {
  const who = ['supervisor', 'session']
    .filter((author) => authors.includes(author))
    .map((author) => `the ${author}`)
    .join(' and ');
  return [
    `Your plan was edited by ${who}. What changed since the version you know:`,
    '',
    '````diff',
    diff,
    '````',
    '',
  ];
}

export function planEditedMessage(authors: readonly string[], diff: string): string {
  return [
    ...planChanges(authors, diff),
    'Work from the edited plan. If you hand in a plan again, write these changes into your report.',
  ].join('\n');
}

/** What `agent_done` answers when the plan it hands in would cover an edit. */
export function planUnreadMessage(authors: readonly string[], diff: string): string {
  return [
    'Not handed in yet.',
    ...planChanges(authors, diff),
    'Write these changes into your report, then call `agent_done` again.',
    'The same plan is refused again: if it already takes these changes in, or you leave one out, say so in the plan in one line.',
  ].join('\n');
}

/** Where a promoted agent reports, and where the report of its former kind stays. */
export interface PromotedReport {
  path: string;
  kept?: string | undefined;
}

export function reportLines({ path, kept }: PromotedReport): string[] {
  return [`Your report: ${path}`, ...(kept ? [`Your earlier report is kept in ${kept}`] : [])];
}

export function promotedMessage(kind: string, report: PromotedReport): string {
  return [
    `You are now ${article(kind)} agent: read your contract with \`agent_brief\`.`,
    ...reportLines(report),
  ].join('\n');
}

export function findingsSentMessage(review: string, findings: readonly Finding[]): string {
  const lines = findings.flatMap((finding) => {
    const location = finding.location ? ` ${finding.location}` : '';
    const entry = [`${finding.n}. [${finding.severity}]${location}: ${finding.text}`];
    if (finding.fix) entry.push(`   Proposed fix: ${finding.fix}`);
    if (finding.reason) entry.push(`   The supervisor adds: ${finding.reason}`);
    return entry;
  });
  return [
    `The human sends you findings of ${review} to fix:`,
    ...lines,
    '',
    'Fix them, then end with `agent_done` again.',
  ].join('\n');
}

/** A gesture on a runner that did not happen: nothing was saved, and no retry is due. */
export function gestureFailure(message: string): string {
  return `Not done: ${message}. Say so.`;
}

/** A tool's write went through, but the server could not move the agent. */
export function runtimeFailure(message: string): string {
  return `Saved, but the server could not run the agent: ${message}. Tell the human; Modify retries.`;
}

const PASS_ON = /^<rucher-wake from="([^"]*)">\n([\s\S]*)\n<\/rucher-wake>$/;
// Neither text may close its block, or pass for the other.
const inert = (text: string) =>
  text.trim().replace(/<(?=\/?(?:rucher-wake|supervisor-reply))/gi, '‹');

/**
 * The message that wakes a session with what agents handed to it, added to one still waiting.
 * `replies` hold what the supervisor sent the agent; the rest is the agent's wording.
 */
export function passOnText(
  agent: string,
  text: string,
  replies: readonly { sent: string; question?: string | undefined }[],
  waiting?: string,
): string {
  const [, from, body] = (waiting && PASS_ON.exec(waiting)) || [];
  const names = new Set([...(from?.split(',') ?? []), agent]);
  const passed = [
    `${agent} relays, in its own words:`,
    inert(text),
    ...replies.flatMap(({ sent, question }) => [
      ...(question ? [`${agent} had asked: ${inert(question)}`] : []),
      `<supervisor-reply to="${agent}">`,
      inert(sent),
      '</supervisor-reply>',
    ]),
  ].join('\n');
  return `<rucher-wake from="${[...names].join(',')}">\n${body ? `${body}\n\n` : ''}${passed}\n</rucher-wake>`;
}

const ENDS = /^<rucher-wake ends="([^"]*)">\n[\s\S]*\n<\/rucher-wake>$/;

const listed = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

// `stuck` and `finished` are said of a job.
const END_CASES = ['ended', 'blocked', 'failed', 'held', 'stuck', 'finished'] as const;
export type EndCase = (typeof END_CASES)[number];

export interface AgentEnd {
  name: string;
  how: EndCase;
  // What it handed in is the session's to judge.
  yours?: boolean;
  // It has a question only the human answers.
  asks?: boolean;
}

const told = (ends: readonly AgentEnd[]) =>
  END_CASES.flatMap((how) => {
    const names = ends.filter((end) => end.how === how).map((end) => end.name);
    return names.length > 0 ? [`${listed(names)} ${how}`] : [];
  }).join(', ');

/** The message that wakes a session when agents of its own ended. */
export function endsWakeText(ends: readonly AgentEnd[]): string {
  const yours = ends.filter((end) => end.yours).map((end) => end.name);
  const left = 'say in one or two lines what is ready, then stop and decide nothing.';
  const jobs = ends.filter((end) => end.how === 'stuck' || end.how === 'finished').length;
  const lead = jobs ? 'You lead the job: act on what its line says.' : '';
  const asking = ends.filter((end) => end.asks).map((end) => end.name);
  const others = yours.length + jobs < ends.length ? ` For the rest, ${left}` : '';
  return [
    `<rucher-wake ends="${ends.map(({ name, how }) => `${name}:${how}`).join(',')}">`,
    `From the server, not the human: ${told(ends)}. The rucher-context lines say more, and what is next.`,
    yours.length > 0
      ? `${listed(yours)} ${yours.length > 1 ? 'wait' : 'waits'} on you: read each report, then answer, triage or send back. Leave any choice the human kept for themselves: what you leave undecided at the end of this turn goes to them.${lead && ` ${lead}`}${others}`
      : lead
        ? `${lead}${others}`
        : `If the human told you to handle this yourself, go on. If not, ${left}`,
    ...(asking.length > 0
      ? [
          `${listed(asking)} ${asking.length > 1 ? 'ask' : 'asks'} the human, who sees the question: do not answer it or send the agent back, whatever you were told to handle.`,
        ]
      : []),
    '</rucher-wake>',
  ].join('\n');
}

// Wrapped as a pass-on is, but written by the server: no reply joins it.
const HANDED = /^<rucher-wake from="([^"]*)">\n\1 leaves the commit of (\S+) to you: /;

export function isPassOn(text: string): boolean {
  return PASS_ON.test(text) && !HANDED.test(text);
}

export function isEndsWake(text: string): boolean {
  return ENDS.test(text);
}

/** The line a client shows for a message that woke the session; undefined for any other text. */
export function wakeLabel(text: string): string | undefined {
  const lead = leadWakeLabel(text);
  if (lead !== undefined) return lead;
  const handed = HANDED.exec(text);
  if (handed) return `Session woken up · ${handed[1]} left it the commit of ${handed[2]}`;
  const passed = PASS_ON.exec(text)?.[1];
  if (passed !== undefined) {
    return `Session woken up · ${listed(passed.split(','))} passed your message on`;
  }
  const ends = endsOf(text);
  return ends && `Session woken up · ${told(ends)}`;
}

function endsOf(text: string): AgentEnd[] | undefined {
  const marked = ENDS.exec(text)?.[1];
  if (marked === undefined) return undefined;
  // Who asks the human is only said in the text.
  const asking = /^(.+) asks? the human, who sees the question/m.exec(text)?.[1];
  const asks = new Set(asking?.split(/, | and /));
  return marked.split(',').map((end) => {
    const [name = '', how] = end.split(':');
    return { name, how: how as EndCase, ...(asks.has(name) ? { asks: true } : {}) };
  });
}

/** A message the server wrote that waits, told to the supervisor. */
export interface WakeNotice {
  title: string;
  what: string;
  // What it holds, to be read on demand.
  details?: { label: string; text: string } | undefined;
  // What removing it loses.
  removal: string;
  // An agent asks the supervisor something, elsewhere.
  asks?: boolean | undefined;
}

const NEVER_TOLD = 'Removed, this session is never told.';

// `who` is absent when the title already says it.
const END_SAID: Record<EndCase, (who: string | undefined, several: boolean) => string> = {
  ended: (who, several) => `${who ?? 'It'} handed in ${several ? 'their reports' : 'its report'}.`,
  blocked: (who, several) => `${who ?? 'It'} ${several ? 'are' : 'is'} blocked.`,
  failed: (who) => `${who ?? 'It'} failed.`,
  held: (who, several) =>
    several
      ? `${who} are held by their checks.`
      : `${who ? `${who}'s` : 'Its'} check holds its work.`,
  stuck: (who, several) =>
    several ? `${who} each have a blocked step.` : `A step of ${who ?? 'it'} is blocked.`,
  finished: (who, several) =>
    several
      ? `${who} have finished all their steps.`
      : `${who ?? 'It'} has finished all its steps.`,
};

function endsNotice(ends: readonly AgentEnd[]): WakeNotice {
  const several = ends.length > 1;
  const said = END_CASES.flatMap((how) => {
    const names = ends.filter((end) => end.how === how).map((end) => end.name);
    if (names.length === 0) return [];
    return [END_SAID[how](several ? listed(names) : undefined, names.length > 1)];
  });
  const asking = ends.filter((end) => end.asks).map((end) => end.name);
  if (asking.length > 0) {
    const who = several ? listed(asking) : 'It';
    const has = asking.length > 1 ? 'have questions' : 'has a question';
    said.push(`${who} ${has} for you, listed with what waits on you.`);
  }
  return {
    title: `From ${listed(ends.map((end) => end.name))}`,
    what: said.join(' '),
    ...(asking.length > 0 ? { asks: true } : {}),
    removal:
      'Removed, this session is not woken: it only gets a short line with your next message.',
  };
}

/** Undefined for a text the server did not write to wake a session. */
export function wakeNotice(text: string): WakeNotice | undefined {
  const ends = endsOf(text);
  if (ends) return endsNotice(ends);
  const [, from, body = ''] = PASS_ON.exec(text) ?? [];
  const handed = HANDED.exec(text);
  if (handed) {
    const [, by = '', agent] = handed;
    return {
      title: `From ${by === 'rucher' ? 'Rucher' : by}`,
      what: `It leaves the commit of ${agent} to this session.`,
      details: { label: 'What this session is asked', text: body },
      removal: `${NEVER_TOLD} The commit of ${agent} stays to be made.`,
    };
  }
  if (from !== undefined) {
    const names = from.split(',');
    return {
      title: `From ${listed(names)}`,
      what: `You told ${names.length > 1 ? 'them' : 'it'} something that concerns this session.`,
      details: {
        label: 'What was passed on',
        text: body
          .replace(/<supervisor-reply to="([^"]*)">\n/g, 'You told $1:\n')
          .replace(/\n<\/supervisor-reply>/g, ''),
      },
      removal: NEVER_TOLD,
    };
  }
  if (COMMAND_ENDED.test(text)) {
    return {
      title: 'From Rucher',
      what: 'A command this session left in the background has ended.',
      details: { label: 'The whole message', text },
      removal: NEVER_TOLD,
    };
  }
  if (text === LIMIT_GO_ON) {
    return {
      title: 'From Rucher',
      what: 'The tokens are back, and this session is told to go on.',
      removal: 'Removed, this session is not told to go on.',
    };
  }
  return undefined;
}

const WHEN = {
  turn: 'This session reads it when its turn ends.',
  after: 'This session reads it after the messages above.',
  reading: 'This session is about to read it.',
  sending: 'It is being sent now.',
  held: 'On hold: this session reads it after your next message.',
  heldOrNow: 'On hold: this session reads it after your next message, or now if you send it.',
  closed: 'This session is not open: it reads it after your next message.',
};
export type WakeMoment = keyof typeof WHEN;

export function wakeNoticeText(
  { what, asks }: Pick<WakeNotice, 'what' | 'asks'>,
  moment: WakeMoment,
): string {
  return `${what} ${WHEN[moment]} ${asks ? 'Answer it there, not here.' : 'This message asks nothing of you.'}`;
}
