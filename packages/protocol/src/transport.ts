export interface Transport {
  send(line: string): void;
  onLine(listener: (line: string) => void): void;
  onClose(listener: (error?: Error) => void): void;
  close(): void;
}

export function memoryTransportPair(): [Transport, Transport] {
  const a = memoryEnd();
  const b = memoryEnd();
  a.peer = b;
  b.peer = a;
  return [a.transport, b.transport];
}

interface MemoryEnd {
  peer: MemoryEnd | undefined;
  closed: boolean;
  lineListeners: ((line: string) => void)[];
  closeListeners: ((error?: Error) => void)[];
  transport: Transport;
}

function memoryEnd(): MemoryEnd {
  const end: MemoryEnd = {
    peer: undefined,
    closed: false,
    lineListeners: [],
    closeListeners: [],
    transport: {
      send(line) {
        const peer = end.peer;
        if (end.closed || !peer) return;
        queueMicrotask(() => {
          if (peer.closed) return;
          for (const listener of peer.lineListeners) listener(line.replace(/\n$/, ''));
        });
      },
      onLine(listener) {
        end.lineListeners.push(listener);
      },
      onClose(listener) {
        end.closeListeners.push(listener);
      },
      close() {
        shut(end);
        if (end.peer) shut(end.peer);
      },
    },
  };
  return end;
}

function shut(end: MemoryEnd): void {
  if (end.closed) return;
  end.closed = true;
  queueMicrotask(() => {
    for (const listener of end.closeListeners) listener();
  });
}
