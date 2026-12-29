export interface SpecIndexRequest {
  folder: string;
  indexFile: string;
  defaultIndexFile: string;
  /** Whether there is an index to start from. */
  update?: boolean | undefined;
  /** The entries to redo; left out, those the folder shows as wrong or outdated. */
  entries?: readonly string[] | undefined;
  /** Where to attach the folder once the index is accepted. */
  attach?: string | undefined;
}

/** What the user sends their session to have an agent write or redo a spec index. */
export function specIndexRequestText(request: SpecIndexRequest): string {
  const { folder, indexFile, defaultIndexFile, update, entries, attach } = request;
  const spec = JSON.stringify({
    folder,
    ...(indexFile === defaultIndexFile ? {} : { index: indexFile }),
    ...(attach ? { attach } : {}),
    ...(entries?.length ? { entries } : {}),
  });
  const verb = update ? 'update' : 'write';
  return [
    `Launch a spec-index agent to ${verb} the spec index of ${folder}: call agent_create, or agent_start in a terminal session and then launch it as told, with kind "spec-index", a short name, a one-line task and spec ${spec}.`,
    'Rucher writes its brief and, once I accept the index, the file: write nothing in that folder yourself.',
    '',
  ].join('\n');
}
