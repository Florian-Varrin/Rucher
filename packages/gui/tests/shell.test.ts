import { expect, test } from 'vite-plus/test';
test('the workspace tabs mount in the top bar tabs slot', async () => {
  const { createSSRApp, h } = await import('vue');
  const { renderToString } = await import('vue/server-renderer');
  const { default: TopBar } = await import('../src/shell/TopBar.vue');
  const app = createSSRApp({
    render: () =>
      h(
        TopBar,
        { connection: 'open' },
        { tabs: () => h('span', { 'data-testid': 'tabs-content' }, 'x') },
      ),
  });
  expect(await renderToString(app)).toMatch(
    /id="tabs"[^>]*><!--\[--><span data-testid="tabs-content"/,
  );
});
