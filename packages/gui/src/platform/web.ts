import { memoryTransportPair } from '@rucher/protocol';
import type { Platform } from './platform.ts';
import { webSocketTransport } from './websocket.ts';

export interface WebOptions {
  // The dev server's WebSocket; without it the GUI runs on the protocol mock.
  url: string | undefined;
  mock: boolean;
}

export function webPlatform(options: WebOptions): Platform {
  return {
    id: 'web',
    async connect() {
      if (options.mock || !options.url) {
        const { serveMock } = await import('../mock/server.ts');
        const [client, server] = memoryTransportPair();
        serveMock(server);
        return client;
      }
      return webSocketTransport(options.url);
    },
    startServer: () => Promise.resolve(),
    notify(title, body) {
      if (typeof Notification === 'undefined') return;
      if (Notification.permission === 'granted') new Notification(title, { body });
      else if (Notification.permission === 'default') {
        void Notification.requestPermission().then((permission) => {
          if (permission === 'granted') new Notification(title, { body });
        });
      }
    },
    openInEditor: () => Promise.resolve(),
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
}
