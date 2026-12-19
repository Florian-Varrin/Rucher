import type { Transport } from '@rucher/protocol';

// One protocol line per WebSocket message.
export function webSocketTransport(url: string): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const lineListeners: ((line: string) => void)[] = [];
    const closeListeners: ((error?: Error) => void)[] = [];
    let opened = false;
    socket.addEventListener('message', (event) => {
      for (const line of String(event.data).split('\n')) {
        if (line) for (const listener of lineListeners) listener(line);
      }
    });
    socket.addEventListener('close', (event) => {
      if (!opened) {
        reject(new Error(`No Rucher server on ${url}`));
        return;
      }
      const error = event.wasClean ? undefined : new Error(`WebSocket closed (${event.code})`);
      for (const listener of closeListeners) listener(error);
    });
    socket.addEventListener('open', () => {
      opened = true;
      resolve({
        send(line) {
          if (socket.readyState !== WebSocket.OPEN) return false;
          socket.send(line.replace(/\n$/, ''));
          return true;
        },
        onLine(listener) {
          lineListeners.push(listener);
        },
        onClose(listener) {
          closeListeners.push(listener);
        },
        close() {
          socket.close();
        },
      });
    });
  });
}
