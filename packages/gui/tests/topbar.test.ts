import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import type { DeskState } from '../src/desk/store.ts';
import TopBar from '../src/shell/TopBar.vue';

// The component compiles for SSR under the node test environment, so it is checked as markup.
async function render(connection: DeskState['connection']): Promise<string> {
  return renderToString(createSSRApp(TopBar, { connection }));
}

test('the dot carries the connection state', async () => {
  expect(await render('reconnecting')).toContain('data-state="reconnecting"');
});
