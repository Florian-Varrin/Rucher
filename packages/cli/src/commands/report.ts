import { spawnSync } from 'node:child_process';
import { type Carnet, locateAgent, reportDocument } from '@rucher/carnet';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { CliError, resolveSession } from '../session.ts';

export interface ReportOptions {
  session?: string | undefined;
  path?: boolean | undefined;
  edit?: boolean | undefined;
  openEditor?: ((editor: string, file: string) => number) | undefined;
}

function runEditor(editor: string, file: string): number {
  const result = spawnSync(`${editor} "$RUCHER_EDIT_FILE"`, {
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, RUCHER_EDIT_FILE: file },
  });
  return result.status ?? 1;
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
  if (options.edit) {
    const editor = io.env.EDITOR || io.env.VISUAL;
    if (!editor) {
      throw new CliError('No editor set', 'set $EDITOR or $VISUAL, or print it without --edit');
    }
    return (options.openEditor ?? runEditor)(editor, document.path);
  }
  io.stdout(`${colorHeadings(document.text, io)}\n`);
  return 0;
}
