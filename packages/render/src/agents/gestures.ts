export const GESTURE_ACTS = [
  'answer',
  'triage',
  'send_back',
  'launch',
  'promote',
  'apply',
  'commit',
  'push',
  'close',
  'amend',
] as const;
export type GestureAct = (typeof GESTURE_ACTS)[number];

export const ACT_WORDS: Record<GestureAct, string> = {
  answer: 'answer',
  triage: 'triage',
  send_back: 'send back',
  launch: 'launch',
  promote: 'promote',
  apply: 'apply',
  commit: 'commit',
  push: 'push',
  close: 'close',
  amend: 'edit the plan of',
};

export type Owner = 'orchestrator' | 'session';

export const ownerName = (owner: Owner) =>
  owner === 'orchestrator' ? 'the orchestrator' : 'the session';

export const GESTURE_REASONS = {
  user: "the user's own gesture",
  words: "on the user's words",
  asked: 'the session acts for the user',
  permitted: 'a permission of the job covers it',
  approved: 'the approval of the job covers it',
  notApproved: 'no approved step covers the question',
  asksUser: 'an open question of its agent is for the user',
  answeredByUser: 'the user answered it',
  nothingLeft: 'its work is done, nothing is left to decide',
  setting: (name: string, value: string) => `autonomy.gestures.${name} is ${value}`,
  needsWords: (act: GestureAct) => `to ${ACT_WORDS[act]} needs the user's words`,
  owned: (owner: Owner) => `${ownerName(owner)} judges it`,
  undecided: (owner: Owner) => `${ownerName(owner)} did not decide`,
  humanOnly: 'only the user decides it',
  refused: 'the user refused it',
};

export const questionKept = (agent: string) =>
  `${agent} has an open question for the user: it keeps its status until they answer`;

const subject = (agents: readonly string[]) => agents.join(', ');

export function heldTitle(act: GestureAct, agents: readonly string[]): string {
  return `Waiting to ${ACT_WORDS[act]} ${subject(agents)}`.trim();
}

export function heldText(held: {
  act: GestureAct;
  agents: readonly string[];
  by: Owner;
  job: number | null;
  steps: readonly string[];
  why: string;
  started?: boolean | undefined;
}): string {
  const where = [
    held.job === null ? undefined : `job ${held.job}`,
    held.steps.length ? `step ${held.steps.join(', ')}` : undefined,
  ].filter(Boolean);
  const asked =
    `${ownerName(held.by)} asks to ${ACT_WORDS[held.act]} ${subject(held.agents)}`.trim();
  const lost = held.started
    ? ' You agreed, but the server stopped before its outcome was known: it may not have been done.'
    : '';
  return `${asked}${where.length ? ` (${where.join(', ')})` : ''}: ${held.why}.${lost}`;
}

export function heldNumbers(noun: string, list: unknown): string {
  const numbers = (list as { n: number }[]).map(({ n }) => n);
  return `${noun}${numbers.length > 1 ? 's' : ''} ${numbers.join(', ')}`;
}

export const heldSubject = (agent: string, detail: string | undefined) =>
  detail ? `${agent} (${detail})` : agent;

/** What a waiting gesture is about, as its row and its yes name it. */
export const heldWhat = (act: GestureAct, subjects: readonly string[]) =>
  `${ACT_WORDS[act]} ${subject(subjects)}`.trim();

export const HELD_LABELS = { run: (what: string) => `Run: ${what}`, refuse: "Don't" };

/** What the tool says at once when a gesture waits. */
export function heldAnswer(act: GestureAct, agents: readonly string[], why: string): string {
  const what = heldWhat(act, agents);
  return `Waiting on the user, not done: ${what} (${why}). Do not wait for the answer: go on with the rest.`;
}

export function heldWithdrawn(act: GestureAct, agents: readonly string[]): string {
  const what = heldWhat(act, agents);
  if (act === 'launch') return `The request to ${what} was withdrawn: it was launched meanwhile.`;
  return `The request to ${what} was withdrawn: ${subject(agents) || 'its subject'} was reworked or closed meanwhile.`;
}

export function heldOutcome(
  act: GestureAct,
  agents: readonly string[],
  outcome: 'run' | 'refused' | 'failed',
  detail?: string,
): string {
  const what = heldWhat(act, agents);
  if (outcome === 'refused') return `The user refused to ${what}.`;
  if (outcome === 'failed') return `The user agreed to ${what}, but it failed: ${detail}`;
  return `The user agreed to ${what}: done${detail ? `\n${detail}` : '.'}`;
}

export function gestureNote(
  act: GestureAct,
  by: string,
  words: string | undefined,
  why: string,
): string {
  const said = words === undefined ? '' : ` · words: ${JSON.stringify(words)}`;
  return `${ACT_WORDS[act]} by ${by} · ${why}${said}`;
}

interface Granted {
  job: number | null;
  acts: readonly string[];
  words: string;
}

const granted = ({ job, acts, words }: Granted) =>
  `${acts.join(', ')} ${job === null ? 'in the next job' : `in job ${job}`} until it ends · words: ${JSON.stringify(words)}`;

export const permissionGiven = (one: Granted) => `Permission given: ${granted(one)}`;

export const permissionCancelled = (one: Granted) =>
  `The user cancelled the permission to ${granted(one)}. Ask again before any of these.`;

export const permissionNotTyped =
  'Not recorded: quote, as written, a whole sentence the user typed to this session in the chat.';

export const permissionWhichJob = 'Several jobs are open: name the one the user means.';

export const permissionJobOver = (job: number) =>
  `Job ${job} is over: it takes no permission. Omit the job to keep it for the next one.`;

export const commitPushed = (repo: string, to: string) => `${repo}: pushed to ${to}`;

export const commitsNotPushed = (repo: string, why: string) =>
  `${repo}: committed, not pushed, as ${why}`;

export const pushFailed = (repo: string, to: string, lines: readonly string[]) =>
  `${repo}: committed, but the push to ${to} failed. Run it again?\n${lines.join('\n')}`;

export const pushNeedsYes = (repo: string, to: string, commits: readonly string[]) =>
  `${repo}: committed, not pushed, as ${to} would also get commits that are not of this job. Push them too?\n${commits.join('\n')}`;

export const pushUnusual = (repo: string, to: string, why: string) =>
  `${repo}: committed, not pushed, as ${why}. Push to ${to}?`;

export const pushOwed = (repo: string, to: string, why: string | undefined) =>
  `${repo}: committed, and the push did not end${why ? `; ${why}` : ''}. Push to ${to}?`;

export const pushStopped = (repo: string, to: string) =>
  `${repo}: the permission to push was cancelled while pushing to ${to}: check what it received`;

export const settingWithdrawn = 'gestures.commit is no longer auto: nothing was committed.';

export const permissionWithdrawn =
  'The permission to commit was cancelled meanwhile: nothing was committed.';
