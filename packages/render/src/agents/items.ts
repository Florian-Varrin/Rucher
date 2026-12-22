import type { Discussion, Finding, Question } from '@rucher/carnet';

export function discussionLabel(discussion: Pick<Discussion, 'item' | 'n' | 'total'>): string {
  return `${discussion.item === 'finding' ? 'R' : 'Q'} ${discussion.n}/${discussion.total}`;
}

/** What a tool returns once an item is under discussion. */
export function underDiscussionText(discussion: Discussion): string {
  return `${discussionLabel(discussion)} under discussion: end your turn; record it once settled`;
}

// One line per open discussion, so a resume needs no memory of the conversation.
export function discussionReminder(discussions: readonly Discussion[]): string | undefined {
  if (!discussions.length) return undefined;
  return discussions
    .map((discussion) => {
      const [record, list] =
        discussion.item === 'finding'
          ? ['review_decide', 'review_findings']
          : ['agent_answer', 'agent_questions'];
      return `💬 ${discussionLabel(discussion)} of ${discussion.agent} under discussion: once settled, ${record} then ${list} to resume.`;
    })
    .join('\n');
}

export function formatFinding(finding: Finding): string {
  const location = finding.location ? ` ${finding.location}` : '';
  const fix = finding.fix ? ` (fix: ${finding.fix})` : '';
  return `${finding.n}/${finding.total} [${finding.severity}]${location} — ${finding.text}${fix}`;
}

export function renderFindings(findings: readonly Finding[]): string {
  const lines = findings.map((finding) => {
    const location = finding.location ? ` \`${finding.location}\`` : '';
    const fix = finding.fix ? `\n   Fix: ${finding.fix}` : '';
    return `${finding.n}. **${finding.severity}**${location}: ${finding.text}${fix}`;
  });
  return `## Findings\n\n${lines.join('\n')}`;
}

export function renderQuestions(questions: readonly Question[]): string {
  const blocks = questions.map((question) => {
    const lines = [`${question.n}. ${question.text}`];
    if (question.context) lines.push(`   Context: ${question.context}`);
    lines.push(`   Recommendation: ${question.recommendation}`);
    if (question.alternatives.length) {
      lines.push(`   Alternatives: ${question.alternatives.join(' · ')}`);
    }
    return lines.join('\n');
  });
  return `## Questions\n\n${blocks.join('\n')}`;
}

function threadSubject(subject: Finding | Question | undefined): string {
  if (!subject) return '';
  if ('severity' in subject) return `\n${formatFinding(subject)}`;
  const lines = [`\n${subject.text}`];
  if (subject.context) lines.push(`Context: ${subject.context}`);
  lines.push(`Recommendation: ${subject.recommendation}`);
  if (subject.alternatives.length) lines.push(`Alternatives: ${subject.alternatives.join(' · ')}`);
  return lines.join('\n');
}

// The block the server puts before the supervisor's words: a history keeps it apart as context.
function serverPart(text: string): string {
  return `<rucher-context>\n${text}\n</rucher-context>`;
}

/**
 * The first message of a thread: the item and the rule of a discussion, then the supervisor's
 * words.
 */
export function renderThreadOpening(
  discussion: Discussion,
  subject: Finding | Question | undefined,
  text: string,
): string {
  const record =
    discussion.item === 'finding' ? 'a decision (and its reason when it has one)' : 'an answer';
  const opening = [
    `The supervisor opens a discussion with you on ${discussion.item === 'finding' ? 'finding' : 'question'} ${discussionLabel(discussion)} of your hand-in.${threadSubject(subject)}`,
    `Discuss only: change no file and settle nothing. Once an outcome is agreed, call discussion_propose with ${record}, then end your turn: the supervisor confirms it.`,
  ].join('\n\n');
  return `${serverPart(opening)}\n\n${text}`;
}

/** A later message of a thread, so an agent with several open tells which item it answers. */
export function renderThreadMessage(discussion: Discussion, text: string): string {
  return `${serverPart(`Re ${discussionLabel(discussion)}`)}\n\n${text}`;
}
