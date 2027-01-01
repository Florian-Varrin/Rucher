import type { LocalAgentStore } from '@cursor/sdk';

// The SDK reads the whole conversation again after each step, and its file store parses the whole
// file for each part read: the end of a long turn took up to hours. One process owns a store, so
// what it has read or written stands.
export function remembering(store: LocalAgentStore): LocalAgentStore {
  const { checkpoints } = store;
  const known = new Map<string, Uint8Array>();
  const key = ({ agentId, blobId }: { agentId: string; blobId: string }) => `${agentId}/${blobId}`;
  return {
    ...store,
    checkpoints: {
      async get(input) {
        const kept = known.get(key(input));
        if (kept) return kept.slice();
        const data = await checkpoints.get(input);
        // A part written meanwhile is newer.
        if (data && !known.has(key(input))) known.set(key(input), Uint8Array.from(data));
        return data;
      },
      async create(input) {
        await checkpoints.create(input);
        known.set(key(input), Uint8Array.from(input.data));
      },
      async update(input) {
        await checkpoints.update(input);
        known.set(key(input), Uint8Array.from(input.data));
      },
      async delete(input) {
        await checkpoints.delete(input);
        known.clear();
      },
      list: (input) => checkpoints.list(input),
    },
  };
}
