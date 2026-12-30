import { openInEditor } from '@rucher/system';
import { type Carnet, locateAgent, pullRequestText, reportDocument } from '@rucher/core';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { CliError, resolveSession } from '../session.ts';

export interface ReportOptions {
  session?: string | undefined;
  path?: boolean | undefined;
  edit?: boolean | undefined;
  commitMessage?: boolean | undefined;
  prBody?: boolean | undefined;
  openEditor?: ((editor: string, file: string) => number) | undefined;
}

function colorHeadings(text: string, io: Io): string {
  const colors = paint(io);
  return text
    .split('\n')
    .map((line) => (/^#{1,3}\s/.test(line) ? colors.bold(line) : line))
    .join('\n');
}

export function reportOnce(carnet: Carnet, io: Io, name: string, options: ReportOptions): number {
  const session =
    options.session || carnet.sessions.list({ includeTemp: true }).length === 0
      ? resolveSession(carnet, options.session)
      : locateAgent(carnet, name).session;
  const document = reportDocument(carnet, session.id, name);
  if (options.path) {
    io.stdout(`${document.path}\n`);
    return 0;
  }
  if (options.commitMessage || options.prBody) {
    const pullRequest = pullRequestText(document.text);
    if (options.commitMessage && !pullRequest.title) {
      throw new CliError(`${name}'s report has no commit message`, 'write the title yourself');
    }
    const parts = [
      options.commitMessage ? pullRequest.title : undefined,
      options.prBody ? pullRequest.body : undefined,
    ].filter((part) => part !== undefined);
    io.stdout(`${parts.join('\n\n')}\n`);
    return 0;
  }
  if (options.edit) {
    const editor = io.env.EDITOR || io.env.VISUAL;
    if (!editor) {
      throw new CliError('No editor set', 'set $EDITOR or $VISUAL, or print it without --edit');
    }
    return (options.openEditor ?? ((command, file) => openInEditor(file, io.env, command)))(
      editor,
      document.path,
    );
  }
  const agent = carnet.agents.require(session.id, name);
  const { compactionsText } = carnet.status.agent(agent);
  if (compactionsText) io.stdout(`${paint(io).dim(compactionsText)}\n\n`);
  io.stdout(`${colorHeadings(document.text, io)}\n`);
  return 0;
}
