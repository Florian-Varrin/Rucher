import type { Transport } from '@rucher/protocol';

export interface CliVersion {
  version: string;
  protocolVersion: number;
}

export interface OpenTarget {
  session: string;
  // null: the session's main.
  agent: string | null;
}

export interface Notification {
  title: string;
  body: string;
  // What a click on the notification opens.
  target?: OpenTarget;
}

// In CSS pixels from the page's top left corner.
export interface DropPoint {
  x: number;
  y: number;
}

export interface NativeImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
  bytes: number;
}

export interface UpdateOutput {
  running: boolean;
  // The JSON lines `rucher update` printed so far, and its stderr.
  output: string;
  errors: string;
  cancelled?: boolean;
  // The app was told to no longer wait for it.
  released?: boolean;
  // Seconds since it last said something.
  silent?: number;
  // The process of a running one.
  pid?: number | null;
}

// `rucher update` run by the host, apart from the app: it goes on when the app closes.
export interface Updater {
  check(): Promise<UpdateOutput>;
  // `yes`: the human agreed to stop what is at work.
  start(yes: boolean): Promise<void>;
  // Null when no update was started, or its end was dismissed.
  status(): Promise<UpdateOutput | null>;
  // Interrupts it; does nothing once an install or the server start has begun.
  cancel(): Promise<void>;
  // Lets the app connect and start a server while it goes on.
  release(): Promise<void>;
  dismiss(): Promise<void>;
  restartApp(): Promise<void>;
}

// What the GUI asks of its host. `tauri` runs in the desktop shell; `web` in a plain browser,
// where native gestures do nothing or fall back to what the browser offers.
export interface Platform {
  readonly id: 'tauri' | 'web';
  connect(): Promise<Transport>;
  startServer(): Promise<void>;
  // The app's own version, and what the installed CLI says of itself; the web host has neither.
  version?(): Promise<string | null>;
  cliVersion?(): Promise<CliVersion>;
  readonly update?: Updater;
  notify(notification: Notification): void;
  setTitle?(title: string): void;
  // The app is opened on a session or an agent: a notification click, or a second launch.
  onOpen?(listener: (target: OpenTarget) => void): () => void;
  // Paths dropped on the window; the web host has none, its drops are handled in the views.
  onDrop?(listener: (paths: string[], at?: DropPoint) => void): () => void;
  pickFiles?(options: { images?: boolean }): Promise<string[]>;
  pickFolder?(): Promise<string | null>;
  // Opens the HTML file of a listed spec entry in the browser.
  openPage?(path: string): Promise<void>;
  // Opens a file of Rucher's config folder. The host refuses any other path.
  openFile?(path: string, line?: number): Promise<void>;
  // Only a path that was dropped or picked can be read; the web host reads files in the page.
  readImage?(path: string): Promise<NativeImage>;
  // The system clipboard's image, for a webview whose paste event leaves it out.
  clipboardImage?(): Promise<NativeImage | null>;
  // The system clipboard's text, for a webview that may refuse to read it; null where the page can.
  clipboardText?(): Promise<string | null>;
}
