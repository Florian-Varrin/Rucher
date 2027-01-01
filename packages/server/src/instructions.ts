import {
  deleteInstructionFile,
  listInstructionFiles,
  renameInstructionFile,
  saveInstructionFile,
  showInstructionFile,
} from '@rucher/core';

export function instructionHandlers(
  env: NodeJS.ProcessEnv,
  changed: (workspace: string | null) => void,
) {
  return {
    'instructions.list': (params: { workspace?: string }) =>
      listInstructionFiles(env, params.workspace),
    'instructions.show': (params: { workspace?: string; id: string }) =>
      showInstructionFile(env, params.workspace, params.id),
    'instructions.save': (params: {
      workspace?: string;
      id: string;
      text: string;
      revision?: string;
    }) => {
      const saved = saveInstructionFile(
        env,
        params.workspace,
        params.id,
        params.text,
        params.revision,
      );
      changed(params.workspace ?? null);
      return saved;
    },
    'instructions.rename': (params: { workspace?: string; id: string; to: string }) => {
      const saved = renameInstructionFile(env, params.workspace, params.id, params.to);
      changed(params.workspace ?? null);
      return saved;
    },
    'instructions.delete': (params: { workspace?: string; id: string }) => {
      const deleted = deleteInstructionFile(env, params.workspace, params.id);
      changed(params.workspace ?? null);
      return deleted;
    },
  };
}
