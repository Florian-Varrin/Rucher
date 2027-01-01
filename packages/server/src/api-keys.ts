import { keysReveal, keysSet } from '@rucher/core';

export function apiKeyHandlers(env: NodeJS.ProcessEnv, changed: () => void) {
  return {
    'keys.set': (params: { id: string; value: string }) => {
      const result = keysSet(env, params);
      changed();
      return result;
    },
    'keys.reveal': (params: { id: string }) => keysReveal(env, params),
  };
}
