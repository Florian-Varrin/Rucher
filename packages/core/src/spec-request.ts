import { shellQuote } from './workspace/undo.ts';

export interface SpecIndexRequest {
  folder: string;
  indexFile: string;
  defaultIndexFile: string;
  /** What to redo in the index there is; absent when there is none to start from. */
  update?: { ids: readonly string[]; problems: readonly string[] } | undefined;
}

function task({ update }: SpecIndexRequest): string {
  if (!update) {
    return 'Read every file of the folder, then write the index: one entry per file worth reading, with its sections when it is long.';
  }
  const parts = [
    update.ids.length
      ? `Read these entries again and rewrite their descriptions and sections: ${update.ids.join(', ')}.`
      : '',
    update.problems.length ? `Fix these problems:\n${update.problems.join('\n')}\n` : '',
    'Leave the other entries as they are, and raise the revision when the index has one.',
  ];
  return parts.filter(Boolean).join(' ');
}

/** What the user sends their session to have one agent write or redo a spec index. */
export function specIndexRequestText(request: SpecIndexRequest): string {
  const { folder, indexFile, defaultIndexFile, update } = request;
  const quoted = shellQuote(folder);
  const option = indexFile === defaultIndexFile ? '' : ` --index ${shellQuote(indexFile)}`;
  const verb = update ? 'update' : 'write';
  return [
    `Launch a cold implement agent without a worktree (isolated: false) to ${verb} the spec index of ${folder}. Its mission:`,
    `${update ? 'Update' : 'Write'} ${folder}/${indexFile}, the index of the spec in that folder. Read its format first with \`rucher spec skill\`. ${task(request)} Change no other file. Run \`rucher spec index ${quoted}${option}\` until it reports no error, then report what you listed and what you were unsure of.`,
    '',
  ].join('\n');
}
