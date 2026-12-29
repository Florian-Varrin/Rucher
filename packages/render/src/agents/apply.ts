// The wording of an apply that waits for a choice.
import type { ApplyBlock, ApplyChoice, ApplyEntry } from '@rucher/protocol';
import { WAITING_NOTE } from './machine.ts';

export const APPLY_LABELS: Record<ApplyChoice, string> = {
  'send-back': 'Send back to the agent',
  'apply-anyway': 'Apply anyway',
  retry: 'Try again',
  cancel: 'Cancel the apply',
};

const CAUSES = {
  conflict: 'a conflict',
  check: 'a failed check',
  target: 'the repo refuses it',
} as const;

export function blockedCauses(blocked: readonly ApplyBlock[]): string {
  return [...new Set(blocked.map((block) => CAUSES[block.cause]))].join(', ');
}

export function blockedTitle(who: string, blocked: readonly ApplyBlock[] | undefined): string {
  if (!blocked) return `${who}'s apply was sent back and nobody works on it`;
  return `${who}'s apply is blocked: ${blockedCauses(blocked)}`;
}

export function blockedText(blocked: readonly ApplyBlock[] | undefined): string {
  if (!blocked) return 'Send it back again, or cancel the apply.';
  return blocked.flatMap((block) => [`${block.repo}:`, ...block.lines]).join('\n');
}

/** What Rucher already did with a blocked apply, under why it is blocked. */
export function triedLines({
  sent,
  stuck,
}: {
  sent: readonly string[];
  stuck?: string | undefined;
}): string[] {
  const times = sent.length === 1 ? 'once' : sent.length === 2 ? 'twice' : `${sent.length} times`;
  return [
    ...(sent.length
      ? [`Already sent back to its agent ${times}: after ${sent.join(', then ')}`]
      : []),
    ...(stuck ? [`Rucher could not move it on: ${stuck}`] : []),
  ];
}

export const commitWaitNote = (reason: string | undefined, level: number) =>
  reason ? `commit ${WAITING_NOTE} (level ${level}): ${reason}` : 'commit runs apply.check';

export const commitUnderWayText = (reason: string | undefined, level: number) =>
  `Already under way, the ${commitWaitNote(reason, level)}. It goes on by itself: do not ask again`;

export const commitRefusedLines = (lines: readonly string[]) => [
  ...lines,
  'apply.check ran on the whole checkout, any other uncommitted work included',
  'Nothing was committed and the work stays applied: commit again once it passes, or commit by hand',
];

export const waitsText = (holder: string) => `Waits for the apply of ${holder}`;

const listed = (names: readonly string[]) => names.join(', ');
export const commitBehindReason = (behind: readonly string[]) =>
  `the server commits it after ${listed(behind)}`;
export const commitWaitsText = (
  agents: readonly string[],
  behind: readonly string[],
  refused: string,
) =>
  `the commit of ${listed(agents)} waits for ${listed(behind)}: the server makes it by itself once that work is committed or taken back. It was refused with:\n${refused}`;
export const commitOrTakeBackReason = (behind: readonly string[]) =>
  `commit or take back the work of ${listed(behind)} first`;
export const notCommitableText = (agent: string) =>
  `${agent} is not waiting for a commit: its work is committed once handed in and applied`;
export const commitMadeText = (agents: readonly string[]) =>
  `The server committed ${listed(agents)}, which was waiting`;
export const commitFailedText = (agents: readonly string[], why: string) =>
  `The waiting commit of ${listed(agents)} was refused, and nothing else is in its way:\n${why}`;
export const handedCommitText = (from: string, agent: string, why: string, words?: string) => {
  const quoted = words === undefined ? '' : ` with \`words\` ${JSON.stringify(words)}`;
  return `<rucher-wake from="${from}">\n${from} leaves the commit of ${agent} to you: ${why}\nMake it with agent_commit${quoted}, after fixing what stops it; leave it only if you cannot.\n</rucher-wake>`;
};
export const commitsAfter = (behind: readonly string[]) => `after ${listed(behind)}`;
export const commitsOnceChecked = (by: string) => `once ${by} has checked it`;

export const applyFeedbackHint = (who: string) => `Send it back to ${who} with this instruction`;

/** What the line of a choice says once it is carried out. */
export function applyOutcome(label: string, entry: ApplyEntry): string {
  if (entry.state !== 'applied') return `${label} → ${entry.agent}`;
  const written = entry.repos.flatMap(({ files }) => files);
  const left = entry.repos.flatMap(({ unwritten }) => unwritten ?? []);
  const wrote = written.length ? `wrote ${written.join(', ')}` : 'nothing to write';
  const marked = entry.flags?.includes('conflicts') ? ', with conflicts' : '';
  const out = left.length
    ? ` · not written: ${left.join(', ')} (the agent's version stays in its worktree)`
    : '';
  return `${label} → ${entry.agent} · ${wrote}${marked}${out}`;
}

const TAKE_UP =
  'Your worktree now holds what the repo has, merged with your work. Resolve any conflict markers, fix what stopped the apply, then finish: the apply is tried again by itself.';

const UNMERGED =
  'Your worktree changed since, so it does not hold what the repo has: finish, and the apply is tried again by itself.';

export function sentBackMessage(
  blocked: readonly ApplyBlock[] | undefined,
  feedback: string | undefined,
  sides: readonly string[],
  merged = true,
): string {
  return [
    `Your apply was sent back to you. ${merged ? TAKE_UP : UNMERGED}`,
    ...sides,
    ...(blocked ? [`What stopped it:\n${blockedText(blocked)}`] : []),
    ...(feedback ? [`From the supervisor: ${feedback}`] : []),
  ].join('\n\n');
}

export function resolveMission(input: {
  agent: string;
  task: string | null;
  report: string | null;
  message: string;
}): string {
  const { agent, task, report, message } = input;
  return [
    `Resolve the apply of ${agent}, which cannot be resumed. You work in its worktree: resolve what stopped its apply and nothing else. The words to it below are now yours.`,
    ...(task ? [`Its task: ${task}`] : []),
    ...(report ? [`Its report: ${report}`] : []),
    message,
  ].join('\n\n');
}

export const resolvingNote = (helper: string) => `${helper} resolves its apply`;

const SAID_LINES = 6;

// One agent of an apply, as `agent_apply` answers it.
export function applyLine(
  entry: ApplyEntry,
  input: {
    check?: string | undefined;
    choices: readonly ApplyChoice[];
    // Who moves a blocked one; the human when unsaid.
    settler?: 'server' | 'owner' | 'human' | undefined;
  },
): string {
  const { agent, state } = entry;
  if (state === 'applied') {
    const files = entry.repos.flatMap((repo) => repo.files).length;
    const left = entry.repos.flatMap(({ unwritten }) => unwritten ?? []);
    const check = entry.flags?.includes('check-failed')
      ? 'apply.check failed, kept'
      : entry.flags?.includes('conflicts')
        ? 'with conflict markers, not checked'
        : input.check
          ? `\`${input.check}\` passed`
          : 'no apply.check set';
    const out = left.length ? ` · not written: ${left.join(', ')}` : '';
    return `${agent}: applied, ${files} file${files === 1 ? '' : 's'} · ${check}${out}`;
  }
  if (state === 'queued') {
    return entry.waitsFor
      ? `${agent}: waiting, behind ${entry.waitsFor}`
      : `${agent}: waiting, until it has handed in and its repo is free`;
  }
  if (state === 'blocked') {
    const said = entry.blocked!.flatMap(({ repo, lines }) => [`${repo}:`, ...lines]);
    const more = said.length > SAID_LINES ? ['…'] : [];
    const who = {
      server: 'the server sends it back to its agent',
      owner: `its job’s owner chooses, with unblock: ${input.choices.join(', ')}`,
      human: `the human chooses: ${input.choices.map((choice) => APPLY_LABELS[choice]).join(', ')}`,
    }[input.settler ?? 'human'];
    return [
      `${agent}: blocked, ${blockedCauses(entry.blocked!)} · ${who}`,
      ...[...said.slice(0, SAID_LINES), ...more].map((line) => `  ${line}`),
    ].join('\n');
  }
  if (state === 'sent-back') return `${agent}: blocked, sent back to its agent`;
  return `${agent}: ${state}`;
}

/** The lines of a list of which some agents are refused: nothing of it is queued. */
export function applyRefusedText(
  agents: readonly string[],
  refused: ReadonlyMap<string, string>,
): string {
  const [first] = refused.keys();
  return agents
    .map((agent) => {
      const why = refused.get(agent);
      return why === undefined
        ? `${agent}: not queued, the list goes as one and ${first} is refused`
        : `${agent}: refused, ${why}`;
    })
    .join('\n');
}
