export interface SpecMission {
  folder: string;
  indexFile: string;
  // The entries to redo; null when the whole index is to be written.
  ids: readonly string[] | null;
  problems: readonly string[];
  // Files of the folder are not in the index.
  leftOut: boolean;
}

function specTask({ ids, problems, leftOut }: SpecMission): string {
  const wrong = problems.length ? `\nProblems to fix:\n${problems.join('\n')}` : '';
  if (ids === null) {
    return `Read every file of the folder, then hand in the whole index: one entry per file worth reading, with its sections when it is long, and name the other files and folders in \`ignore\`.${wrong}`;
  }
  const parts = [
    ids.length
      ? `Read these entries again and rewrite their descriptions and sections: ${ids.join(', ')}.`
      : '',
    leftOut
      ? 'Of the files not in the index, list those worth reading and name the others in `ignore`.'
      : '',
    'Leave every other entry exactly as it is, in its place, and raise the revision when the index has one. Hand in the whole index.',
  ];
  return `${parts.filter(Boolean).join(' ')}${wrong}`;
}

/** The brief of a spec-index agent. */
export function specMissionText(mission: SpecMission): string {
  const { folder, indexFile, ids } = mission;
  return [
    `${ids === null ? 'Write' : 'Update'} the index ${indexFile} of the spec folder ${folder}. Read its format first with \`rucher spec skill\`.`,
    specTask(mission),
  ].join(' ');
}

export function specRefusedText(problems: readonly string[]): string {
  return `The index is refused, fix its block and hand in again:\n${problems.join('\n')}`;
}

export function specChangedText(file: string): string {
  return `${file} changed since this agent started: nothing is written. Send it back, so that it starts from the file as it is now.`;
}

export function specRebasedText(file: string): string {
  return `${file} changed since you started: read it again. The entries and ignored paths changed by hand stay exactly as the file has them.`;
}

export function specUnreadableText(file: string): string {
  return `${file} changed since this agent started and cannot be read as an index: nothing is written. Fix the file, then send it back.`;
}

export function specDroppedText(paths: readonly string[]): string {
  return `No longer has: ${paths.join(', ')}.`;
}

export function specCommentsLostText(comments: readonly string[]): string {
  return `Comments lost:\n${comments.join('\n')}`;
}

export function specPendingText(
  file: string,
  ids: readonly string[] | null,
  entries: number,
): string {
  const count = `${entries} ${entries === 1 ? 'entry' : 'entries'}`;
  if (ids === null) return `Writes ${file}: ${count}.`;
  const redone = ids.length ? ` Redone: ${ids.join(', ')}.` : '';
  return `Updates ${file}: ${count}.${redone}`;
}

export function specAcceptedText(accepted: {
  agent: string;
  file: string;
  attached?: string | undefined;
}): string {
  const { agent, file, attached } = accepted;
  const where = attached ? `, its folder attached to ${attached}` : '';
  return `${file} written${where}; ${agent} closed`;
}

export function specTakenText(agent: string, file: string, running: boolean): string {
  const state = running ? 'is already at work on' : 'already holds, waiting for you,';
  return `${agent} ${state} ${file}: no second agent is started`;
}
