// What a cold agent's mission is pre-filled from, already named for the human to read.
export type MissionAttachment =
  | { type: 'deliverable'; agent: string; section: 'plan' | 'report' }
  | { type: 'for_main'; agent: string }
  | { type: 'findings'; review: string; n: readonly number[] }
  | { type: 'doc'; label: string };

export interface ColdMissionInput {
  task: string | undefined;
  step?: { workflow: string; index: number } | undefined;
  attachments: readonly MissionAttachment[];
}

function attachmentLabel(attachment: MissionAttachment): string {
  switch (attachment.type) {
    case 'deliverable':
      return `the ${attachment.section} of ${attachment.agent}`;
    case 'for_main':
      return `the report of ${attachment.agent}`;
    case 'findings':
      return `findings ${attachment.n.join(', ')} of ${attachment.review}`;
    case 'doc':
      return attachment.label;
  }
}

function joined(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

const LABEL_LENGTH = 80;

/** The one-line label of an agent: the first sentence of its instruction, cut to a line. */
export function taskLabel(instruction: string): string {
  const flat = instruction.trim().replace(/\s+/g, ' ');
  const sentence = flat.split(/(?<=[.!?])\s/)[0] ?? '';
  return sentence.length <= LABEL_LENGTH
    ? sentence
    : `${sentence.slice(0, LABEL_LENGTH - 1).trimEnd()}…`;
}

/** The cold mission a direct launch starts from, for the human to edit. */
export function coldMissionText(input: ColdMissionInput): string {
  const task = input.task?.trim();
  const lines = task ? [sentence(task)] : [];
  const context = [
    input.step ? `Step ${input.step.index + 1} of the ${input.step.workflow} workflow.` : '',
    input.attachments.length ? `Attached: ${joined(input.attachments.map(attachmentLabel))}.` : '',
  ].filter(Boolean);
  if (context.length > 0) lines.push('', context.join(' '));
  return lines.join('\n');
}

export interface LaunchRequestInput {
  proposal: number;
  instruction: string;
  // What the human chose, kept as chosen; none when the main decides.
  pick?: { name: string; workflow: boolean } | undefined;
  attachments: readonly MissionAttachment[];
  // The attachments as launch_prepare takes them.
  attachmentInputs?: readonly unknown[] | undefined;
}

/** What the main receives when the human asks it to prepare a launch. */
export function launchRequestText(input: LaunchRequestInput): string {
  const pick = !input.pick
    ? 'Kind or workflow: not chosen, pick it.'
    : input.pick.workflow
      ? `Workflow: ${input.pick.name}, chosen by the human, keep it. Write the first step's brief only.`
      : `Kind: ${input.pick.name}, chosen by the human, keep it.`;
  const lines = [`Launch request ${input.proposal}.`, '', input.instruction.trim(), '', pick];
  if (input.attachments.length > 0) {
    lines.push(
      `Attached: ${joined(input.attachments.map(attachmentLabel))}. Pass them on as \`attachments\`: ${JSON.stringify(input.attachmentInputs ?? [])}.`,
    );
  }
  lines.push(
    'A fork needs no mission.',
    `Call \`launch_prepare\` with proposal ${input.proposal}: a name, a one-line task label, the mode, and for a cold agent a mission, \`why\` and \`done\` written from the conversation. Do not launch it: the supervisor does.`,
  );
  return lines.join('\n');
}

/** The proposal a launch request's text is about; undefined for any other text. */
export function launchRequestOf(text: string): number | undefined {
  const found = /^Launch request (\d+)\./.exec(text);
  return found ? Number(found[1]) : undefined;
}

const LABEL_MAX_CHARACTERS = 120;

/** The one-line event a launch request shows as in the main's thread. */
export function launchRequestLabel(proposal: number, instruction: string): string {
  const flat = (instruction.trim().split('\n')[0] ?? '').replace(/\s+/g, ' ');
  const label = `Launch request ${proposal}: ${flat}`;
  return label.length > LABEL_MAX_CHARACTERS
    ? `${label.slice(0, LABEL_MAX_CHARACTERS - 1)}…`
    : label;
}
