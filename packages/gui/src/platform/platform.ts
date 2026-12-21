import type { Transport } from '@rucher/protocol';

export interface CliVersion {
  version: string;
  protocolVersion: number;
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
  notify(title: string, body: string): void;
  editText(text: string): Promise<string | null>;
  pickFile(): Promise<string | null>;
}
