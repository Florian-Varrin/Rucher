import { memoryTransportPair } from '@rucher/protocol';
import type { SituationName } from '../mock/room.ts';
import type { MockSecond } from '../mock/server.ts';
import type { OpenTarget, Platform } from './platform.ts';
import { webSocketTransport } from './websocket.ts';

export interface WebOptions {
  // The dev server's WebSocket; without it the GUI runs on the protocol mock.
  url: string | undefined;
  mock: boolean;
  // The state of the mock's second harness.
  second?: string | undefined;
  // The situation of the mock's room.
  room?: string | undefined;
}

export function webPlatform(options: WebOptions): Platform {
  const openers = new Set<(target: OpenTarget) => void>();
  return {
    id: 'web',
    async connect() {
      if (options.mock || !options.url) {
        const { serveMock } = await import('../mock/server.ts');
        const [client, server] = memoryTransportPair();
        serveMock(server, undefined, undefined, {
          liveJob: true,
          destinations: true,
          ...(options.second ? { second: options.second as MockSecond } : {}),
          ...(options.room ? { room: options.room as SituationName } : {}),
        });
        return client;
      }
      return webSocketTransport(options.url);
    },
    startServer: () => Promise.resolve(),
    notify({ title, body, target }) {
      if (typeof Notification === 'undefined') return;
      const show = () => {
        const notification = new Notification(title, { body });
        if (target) {
          notification.onclick = () => {
            window.focus();
            for (const listener of openers) listener(target);
          };
        }
      };
      if (Notification.permission === 'granted') show();
      else if (Notification.permission === 'default') {
        void Notification.requestPermission().then((permission) => {
          if (permission === 'granted') show();
        });
      }
    },
    onOpen(listener) {
      openers.add(listener);
      return () => openers.delete(listener);
    },
    setTitle(title) {
      document.title = title;
    },
    async openFile(path) {
      window.prompt('File', path);
    },
  };
}
