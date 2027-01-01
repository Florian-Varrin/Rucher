// What the server says to and about a job's orchestrator.

export const ORCHESTRATOR_CONTRACT = [
  '- You lead the approved steps of one job. You do not write code, commit or push.',
  '- Do not leave the approved steps unless one is blocked or the human tells you to; say why when you do.',
  '- Triage, send backs and answers inside the approved loops are yours. Read with agent_report, agent_questions and review_findings.',
  '- Leave to the human any choice they kept for themselves, in what you heard, the brief or the plan: pass it up, never answer it. A question of an agent outside the approved steps is theirs too.',
  '- Apply and commit need words of the human, said in the discussion you inherited or to you, or a permission the job holds. Without them, pass it up. Give the words you rely on in `words`.',
  '- Under either, commit each agent with `agent_commit` once it is applied and `apply.check`, when set, passed, without waiting for the job’s end.',
  '- Never run a test suite or a build: verify steps do.',
  '- Where `gestures.commit` is `auto`, the server commits applied work by itself and tells you; make with `agent_commit` only one it could not, once what stopped it is fixed.',
  '- A review that ends clean holds its target until you close it with `agent_drop`.',
  '- Once every step is finished, call `job_done` with a short summary of what was done; once work is applied, `commit: true` when the user asked for a commit and `commit: false` when not. It refuses with what is missing: see to it, or pass it up. Never say the job is done otherwise.',
  '- A blocked apply or step, a held verify, a job you stopped and an agent its environment stopped are yours: settle them (`unblock`, `review_decide`, `agent_modify`) or pass them up. Applying anyway and taking work back (`agent_apply` with `unapply`) need words or a permission.',
  '- Pass up what you cannot decide: `agent_update` with the agent and `pass_up` (why), your own name for what the steps wait for and, with no permission to apply, the applies left to you.',
  '- The server starts the steps and wakes you; between wakes, end your turn. Never wait, poll or call `agent_done`.',
  '- Lines of a `<rucher-wake>` or `<rucher-context>` block are the server’s: act on them, never answer them.',
  '- Your tools reach your job only.',
  '- A fix outside the plan, while a spec is attached, names the step it is about (`target`), the spec pieces (a `doc` attachment), or `target: none`. A review of a `main:` range attaches them as `doc` documents.',
].join('\n');

export interface LeadStep {
  id: string;
  title: string;
  kind: string | undefined;
  state: string;
  goal?: string | undefined;
}

export interface LeadBriefInput {
  words?: string | undefined;
  brief?: string | undefined;
  name: string;
  job: number;
  title: string;
  steps: readonly LeadStep[];
  // Where the approved plans were written.
  reports: readonly string[];
  // Extra rules of the workspace.
  rules?: string | undefined;
  // The map of the specs attached for it.
  specs?: string | undefined;
  // run.allowed, when the owner picks from it.
  allowed?: string | undefined;
}

export function leadBrief(input: LeadBriefInput): string {
  const steps = input.steps.map(
    ({ id, title, kind, state, goal }) =>
      `- ${id} (${[kind, state].filter(Boolean).join(', ')}): ${title}${goal ? `. Goal: ${goal}` : ''}`,
  );
  return [
    `You are \`${input.name}\`, the orchestrator of job ${input.job} "${input.title}".`,
    '',
    'Your contract:',
    ORCHESTRATOR_CONTRACT,
    ...(input.rules ? ['', input.rules] : []),
    ...(input.brief ? ['', `The session's brief to you: ${input.brief}`] : []),
    ...(input.words
      ? [
          '',
          `The user's words for this job: ${JSON.stringify(input.words)}. If they cover an apply or a commit, make it with them as \`words\`; else pass it up.`,
        ]
      : []),
    '',
    'Approved steps:',
    ...steps,
    ...(input.reports.length ? ['', `Plan: ${input.reports.join(', ')}`] : []),
    ...(input.specs ? ['', input.specs] : []),
    ...(input.allowed ? ['', input.allowed] : []),
  ].join('\n');
}

export function leadFirstMessage(brief: string, cold: boolean): string {
  return [
    brief,
    '',
    cold
      ? 'You did not hear the discussion of the session: read the plan before you decide anything.'
      : 'You are a copy of the session: you know what was said there.',
    'Nothing needs you yet: end your turn with one line.',
  ].join('\n');
}

const LEAD_WAKE = /^<rucher-wake job="(\d+)">\n[\s\S]*\n<\/rucher-wake>$/;

export function leadWakeText(job: number, lines: readonly string[], cut: boolean): string {
  return [
    `<rucher-wake job="${job}">`,
    cut
      ? 'From the server, not the human. Your turn was cut before its end: check what is already done, then go on with:'
      : 'From the server, not the human. Since your last turn:',
    ...lines,
    '</rucher-wake>',
  ].join('\n');
}

export function leadWakeLabel(text: string): string | undefined {
  const job = LEAD_WAKE.exec(text)?.[1];
  return job === undefined ? undefined : `Orchestrator of job ${job} woken up`;
}

export const LEAD_ITEM_TITLE = 'Nobody leads this job';
export const leadItemText = (name: string, cause: string) =>
  `${name}, its orchestrator, is stopped: ${cause}. Its agents go on, and nothing judges what they hand in.`;
export const LEAD_LABELS = {
  replace: 'Start a new orchestrator',
  session: 'Lead from the session',
} as const;
export const LEAD_REPLY = {
  replace: 'A new orchestrator starts',
  session: 'The session leads the job',
} as const;

export const notOfJob = (lead: string, job: number, what: string) =>
  `${lead} leads job ${job} only: ${what} is not of it`;
export const sessionGesture = (lead: string, job: number, tool: string) =>
  `${lead} leads job ${job} only: ${tool} is the session’s`;
const items = (count: number) => `${count} item${count > 1 ? 's' : ''}`;
export const passUpText = (
  name: string,
  { passed, toSession }: { passed: number; toSession: number },
) => {
  const said = [
    ...(passed ? [`${items(passed)} passed up to the human`] : []),
    ...(toSession ? [`${items(toSession)} left to the session, whose commit is allowed`] : []),
  ];
  return `${name}: ${said.join(', ') || 'nothing waits that could be passed up'}`;
};
