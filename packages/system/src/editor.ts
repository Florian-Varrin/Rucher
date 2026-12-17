import { runCommand } from './run.ts';

export function editorCommand(env: NodeJS.ProcessEnv): string {
  return env.VISUAL || env.EDITOR || 'vi';
}

// Through the shell, so an editor set with arguments ("code --wait") works.
export function openInEditor(
  file: string,
  env: NodeJS.ProcessEnv,
  editor = editorCommand(env),
): number {
  const result = runCommand(`${editor} "$RUCHER_EDIT_FILE"`, [], {
    shell: true,
    stdio: 'inherit',
    env: { ...env, RUCHER_EDIT_FILE: file },
  });
  return result.status ?? 1;
}
