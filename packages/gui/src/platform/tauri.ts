import { getVersion } from '@tauri-apps/api/app';
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import type { Transport } from '@rucher/protocol';
import type {
  CliVersion,
  NativeImage,
  Notification,
  OpenTarget,
  Platform,
  UpdateOutput,
} from './platform.ts';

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

async function notify({ title, body, target }: Notification): Promise<void> {
  try {
    const clickable = await invoke<boolean | undefined>('notify', {
      title,
      body,
      session: target?.session ?? null,
      agent: target?.agent ?? null,
    });
    if (clickable) return;
    if (await isPermissionGranted()) sendNotification({ title, body });
    else if ((await requestPermission()) === 'granted') sendNotification({ title, body });
  } catch {
    // Notifications are best effort.
  }
}

// An event of the shell, until the returned function is called.
function subscribe<T>(event: string, listener: (payload: T) => void): () => void {
  let stopped = false;
  const unlisten = listen<T>(event, (message) => listener(message.payload)).catch(() => () => {});
  void unlisten.then((stop) => {
    if (stopped) stop();
  });
  return () => {
    stopped = true;
    void unlisten.then((stop) => stop());
  };
}

function onOpen(listener: (target: OpenTarget) => void): () => void {
  const open = (target: { session?: string | null; agent?: string | null }) => {
    const session = target.session;
    if (session) listener({ session, agent: target.agent ?? null });
  };
  const stop = subscribe<{ session?: string | null; agent?: string | null }>('rucher://open', open);
  // The launch argv, which came before the page listened.
  void invoke<{ session?: string | null; agent?: string | null } | null>('take_pending_open')
    .then((target) => target && open(target))
    .catch(() => {});
  return stop;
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
    update: {
      check: () => invoke<UpdateOutput>('rucher_update_check'),
      start: (yes) => invoke<void>('rucher_update_start', { yes }),
      status: () => invoke<UpdateOutput | null>('rucher_update_status'),
      cancel: () => invoke<void>('rucher_update_cancel'),
      release: () => invoke<void>('rucher_update_release'),
      dismiss: () => invoke<void>('rucher_update_dismiss'),
      restartApp: () => invoke<void>('rucher_restart_app'),
    },
    notify(notification) {
      void notify(notification);
    },
    setTitle(title) {
      void getCurrentWindow()
        .setTitle(title)
        .catch(() => {});
    },
    onOpen,
    onDrop: (listener) =>
      subscribe<{ paths: string[]; x: number; y: number }>('rucher://drop', ({ paths, x, y }) =>
        listener(paths, { x, y }),
      ),
    pickFiles: ({ images = false }) => invoke<string[]>('pick_files', { images }),
    pickFolder: () => invoke<string | null>('pick_folder'),
    openPage: (path) => invoke<void>('open_spec_page', { path }),
    openFile: (path) => invoke<void>('open_rucher_file', { path }),
    readImage: (path) => invoke<NativeImage>('read_image', { path }),
    clipboardImage: () => invoke<NativeImage | null>('clipboard_image'),
    clipboardText: () => invoke<string | null>('clipboard_text'),
  };
}
