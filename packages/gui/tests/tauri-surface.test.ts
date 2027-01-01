import { readFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';

const shell = new URL('../src-tauri/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, shell), 'utf8');

// The webview may call these and nothing else: a command added here is reviewed on purpose.
const COMMANDS = [
  'rucher_start_server',
  'rucher_cli_version',
  'rucher_update_check',
  'rucher_update_start',
  'rucher_update_status',
  'rucher_update_cancel',
  'rucher_update_release',
  'rucher_update_dismiss',
  'rucher_restart_app',
  'rucher_connect',
  'rucher_send',
  'rucher_close',
  'take_pending_open',
  'pick_files',
  'pick_folder',
  'open_spec_page',
  'open_rucher_file',
  'read_image',
  'clipboard_image',
  'clipboard_text',
  'notify',
];

test('the shell registers exactly the allowed commands', () => {
  const handler = /generate_handler!\[([^\]]*)\]/.exec(read('src/lib.rs'))![1]!;
  const registered = handler
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  expect([...registered].sort()).toEqual([...COMMANDS].sort());
});

test('every command the platform invokes is registered', () => {
  const source = readFileSync(new URL('../src/platform/tauri.ts', import.meta.url), 'utf8');
  const invoked = [...source.matchAll(/invoke<[^>]*(?:<[^>]*>)?[^>]*>\(\s*'([a-z_]+)'/g)].map(
    (match) => match[1],
  );
  const bare = [...source.matchAll(/invoke\(\s*'([a-z_]+)'/g)].map((match) => match[1]);
  for (const command of new Set([...invoked, ...bare])) expect(COMMANDS).toContain(command);
});

test('the default capability grants the core, window title and notification permissions only', () => {
  const capability = JSON.parse(read('capabilities/default.json')) as {
    windows: string[];
    permissions: string[];
  };
  expect(capability.windows).toEqual(['main']);
  expect(capability.permissions).toEqual([
    'core:default',
    'core:window:allow-set-title',
    'notification:default',
  ]);
});

test('native drops are on, and the window offers no file system access', () => {
  const config = JSON.parse(read('tauri.conf.json')) as {
    app: { windows: { dragDropEnabled: boolean }[]; security: { csp: string } };
  };
  expect(config.app.windows[0]!.dragDropEnabled).toBe(true);
  expect(config.app.security.csp).not.toContain('asset:');
});
