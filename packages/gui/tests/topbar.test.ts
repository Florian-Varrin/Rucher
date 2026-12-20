import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import type { PupitreState } from '../src/pupitre/store.ts';
import TopBar from '../src/shell/TopBar.vue';
import type { View } from '../src/shell/view.ts';

// The component compiles for SSR under the node test environment, so it is checked as markup.
async function render(view: View, connection: PupitreState['connection']): Promise<string> {
  return renderToString(createSSRApp(TopBar, { view, connection }));
}

function button(html: string, testid: string): string {
  return html.match(new RegExp(`<button[^>]*data-testid="${testid}"[^>]*>`))![0];
}

test('aria-current marks only the active view', async () => {
  const html = await render('config', 'open');
  expect(button(html, 'open-config')).toContain('aria-current="page"');
  expect(button(html, 'open-sessions')).not.toContain('aria-current');
  expect(button(html, 'open-editors')).not.toContain('aria-current');
});

test('Types & workflows and Config are disabled until the connection is open', async () => {
  const reconnecting = await render('sessions', 'reconnecting');
  expect(button(reconnecting, 'open-sessions')).not.toContain('disabled');
  expect(button(reconnecting, 'open-editors')).toContain('disabled');
  expect(button(reconnecting, 'open-config')).toContain('disabled');
  const open = await render('sessions', 'open');
  expect(button(open, 'open-editors')).not.toContain('disabled');
  expect(button(open, 'open-config')).not.toContain('disabled');
});

test('the dot carries the connection state', async () => {
  expect(await render('sessions', 'reconnecting')).toContain('data-state="reconnecting"');
});
