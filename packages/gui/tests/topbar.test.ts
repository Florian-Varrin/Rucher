import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import type { DeskState } from '../src/desk/store.ts';
import TopBar from '../src/shell/TopBar.vue';

// The component compiles for SSR under the node test environment, so it is checked as markup.
async function render(connection: DeskState['connection']): Promise<string> {
  return renderToString(createSSRApp(TopBar, { connection }));
}

test('the server state shows only while not connected', async () => {
  expect(await render('open')).toMatch(/data-state="open"[^>]*><\/p>/);
  expect(await render('reconnecting')).toMatch(/data-state="reconnecting"[^>]*>reconnecting</);
});
