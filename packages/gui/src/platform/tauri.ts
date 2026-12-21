import { getVersion } from '@tauri-apps/api/app';
import { Channel, invoke } from '@tauri-apps/api/core';
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import type { Transport } from '@rucher/protocol';
import type { CliVersion, Platform } from './platform.ts';

type RelayEvent = { kind: 'line'; line: string } | { kind: 'close'; error?: string | null };

function messageOf(error: unknown): string {
  return String((error as Error)?.message ?? error);
}

async function connect(): Promise<Transport> {
  const lineListeners: ((line: string) => void)[] = [];
  const closeListeners: ((error?: Error) => void)[] = [];
  // Lines can arrive before the caller registers its listener.
  const pending: string[] = [];
  let closed = false;
  let closeSettled = false;
  let closeNotified = false;
  let closeError: Error | undefined;
  let queue: Promise<void> = Promise.resolve();
  function notifyClose(error?: Error): void {
    closed = true;
    if (closeSettled) return;
    closeSettled = true;
    closeNotified = true;
    closeError = error;
    for (const listener of closeListeners) listener(error);
  }
  const channel = new Channel<RelayEvent>();
  channel.onmessage = (event) => {
    if (event.kind === 'line') {
      if (lineListeners.length === 0) pending.push(event.line);
      else for (const listener of lineListeners) listener(event.line);
    } else {
      notifyClose(event.error ? new Error(event.error) : undefined);
    }
  };
  let id: number;
  try {
    id = await invoke<number>('rucher_connect', { onEvent: channel });
  } catch (error) {
    throw new Error(messageOf(error));
  }
  return {
    send(line) {
      if (closed) return false;
      // Tauri does not guarantee that concurrent invokes reach Rust in call order.
      queue = queue.then(async () => {
        if (closed) return;
        try {
          if (!(await invoke<boolean>('rucher_send', { id, line: line.replace(/\n$/, '') })))
            notifyClose();
        } catch (error) {
          notifyClose(new Error(messageOf(error)));
        }
      });
      return true;
    },
    onLine(listener) {
      lineListeners.push(listener);
      for (const line of pending.splice(0)) listener(line);
    },
    onClose(listener) {
      closeListeners.push(listener);
      if (closeNotified) listener(closeError);
    },
    close() {
      void invoke('rucher_close', { id });
      notifyClose();
    },
  };
}

async function notify(title: string, body: string): Promise<void> {
  try {
    if (await isPermissionGranted()) sendNotification({ title, body });
    else if ((await requestPermission()) === 'granted') sendNotification({ title, body });
  } catch {
    // Notifications are best effort.
  }
}

export function tauriPlatform(): Platform {
  return {
    id: 'tauri',
    connect,
    async startServer() {
      await invoke<string>('rucher_start_server');
    },
    version: () => getVersion(),
    async cliVersion() {
      return JSON.parse(await invoke<string>('rucher_cli_version')) as CliVersion;
    },
    notify(title, body) {
      void notify(title, body);
    },
    editText: (text) => invoke<string | null>('edit_text', { text }),
    pickFile: () => Promise.resolve(null),
  };
}
