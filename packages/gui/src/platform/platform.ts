import type { Transport } from '@rucher/protocol';

// What the GUI asks of its host. `tauri` runs in the desktop shell; `web` in a plain browser,
// where native gestures do nothing or fall back to what the browser offers.
export interface Platform {
  readonly id: 'tauri' | 'web';
  connect(): Promise<Transport>;
  startServer(): Promise<void>;
  notify(title: string, body: string): void;
  openInEditor(path: string): Promise<void>;
  editText(text: string): Promise<string | null>;
  pickFile(): Promise<string | null>;
}
