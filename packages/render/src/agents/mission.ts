// What a cold agent's mission is pre-filled from, already named for the human to read.
export type MissionAttachment =
  | { type: 'deliverable'; agent: string; section: 'plan' | 'report' }
  | { type: 'for_main'; agent: string }
  | { type: 'findings'; review: string; n: readonly number[] }
  | { type: 'doc'; label: string };

export interface ColdMissionInput {
  task: string | undefined;
  kind: string;
  step?: { workflow: string; index: number } | undefined;
  attachments: readonly MissionAttachment[];
}

const article = (kind: string) => (/^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`);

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

/** The cold mission the launch card offers, for the human to edit. */
export function coldMissionText(input: ColdMissionInput): string {
  const task = input.task?.trim();
  const lines = task ? [/[.!?]$/.test(task) ? task : `${task}.`, ''] : [];
  const step = input.step
    ? `, step ${input.step.index + 1} of the ${input.step.workflow} workflow`
    : '';
  const attached = input.attachments.length
    ? ` Attached: ${joined(input.attachments.map(attachmentLabel))}.`
    : '';
  lines.push(`You are ${article(input.kind)} agent${step}.${attached}`);
  return lines.join('\n');
}

export interface AskMainInput extends ColdMissionInput {
  step?: { workflow: string; index: number; run?: number | undefined } | undefined;
}

/** What the launch card sends the main when the human has it write the cold mission. */
export function askMainText(input: AskMainInput): string {
  const task = input.task?.trim().replace(/[.!?]$/, '');
  const step = input.step
    ? ` as step ${input.step.index + 1} of the ${input.step.workflow} workflow`
    : '';
  const how = !input.step
    ? `kind: ${input.kind}`
    : input.step.run === undefined
      ? `kind: ${input.step.workflow}`
      : `workflow_run: ${input.step.run}`;
  const attached = input.attachments.length
    ? ` Attached: ${joined(input.attachments.map(attachmentLabel))}.`
    : '';
  return [
    `Launch a cold ${input.kind} agent${step}${task ? ` for this task: ${task}.` : '.'}`,
    attached,
    ` Write its mission, then launch it: \`agent_create\` with \`${how}\`${input.attachments.length ? ', `cold: true` and the attachments' : ' and `cold: true`'}.`,
  ].join('');
}
