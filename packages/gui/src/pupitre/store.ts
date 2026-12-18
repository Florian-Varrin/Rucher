import { reactive } from 'vue';
import { type Client, createClient, handshake, type MethodResult } from '@rucher/protocol';
import type { Platform } from '../platform/index.ts';

export type Snapshot = MethodResult<'state.snapshot'>;

export interface PupitreState {
  connection: 'connecting' | 'open' | 'closed';
  error: string | null;
  snapshot: Snapshot | null;
}

export interface Pupitre {
  readonly state: PupitreState;
  start(): Promise<void>;
  resolvePermission(id: string, decision: 'allow' | 'deny'): Promise<void>;
}

// The server pushes changes, not states: each batch is followed by a fresh snapshot.
export function createPupitre(platform: Platform): Pupitre {
  const state = reactive<PupitreState>({ connection: 'connecting', error: null, snapshot: null });
  let client: Client | undefined;
  let refreshing: Promise<void> | undefined;
  let again = false;

  async function refresh(): Promise<void> {
    if (refreshing) {
      again = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        again = false;
        state.snapshot = await client!.request('state.snapshot', {});
      } while (again);
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }

  function fail(error: unknown): void {
    state.error = (error as Error).message;
  }

  return {
    state,
    async start() {
      try {
        client = createClient(await platform.connect());
        client.onClose(() => {
          state.connection = 'closed';
        });
        await handshake(client, { name: 'rucher-gui' });
        await refresh();
        for (const event of ['changes', 'permission.requested', 'permission.resolved'] as const) {
          client.on(event, () => void refresh().catch(fail));
        }
        await client.request('state.subscribe', { since: state.snapshot!.seq });
        state.connection = 'open';
      } catch (error) {
        state.connection = 'closed';
        fail(error);
      }
    },
    async resolvePermission(id, decision) {
      try {
        await client!.request('permission.resolve', { id, decision });
        await refresh();
      } catch (error) {
        fail(error);
      }
    },
  };
}
