import { expect, test } from 'vite-plus/test';
import { createView, showsWorkspaceTabs } from '../src/shell/view.ts';

function fakeWindow(hash = ''): Window {
  const target = new EventTarget();
  return Object.assign(target, { location: { hash } }) as unknown as Window;
}

test('the view starts from the URL hash and falls back to sessions', () => {
  expect(createView(fakeWindow('#config')).current).toBe('config');
  expect(createView(fakeWindow('#/editors')).current).toBe('editors');
  expect(createView(fakeWindow('#nope')).current).toBe('sessions');
  expect(createView(fakeWindow()).current).toBe('sessions');
});

test('switching a view writes the hash, and the sessions view clears it', () => {
  const target = fakeWindow();
  const view = createView(target);
  view.set('editors');
  expect(view.current).toBe('editors');
  expect(target.location.hash).toBe('editors');
  view.set('sessions');
  expect(target.location.hash).toBe('');
});

test('a hash change from outside moves the view until disposed', () => {
  const target = fakeWindow();
  const view = createView(target);
  target.location.hash = '#config';
  target.dispatchEvent(new Event('hashchange'));
  expect(view.current).toBe('config');
  view.dispose();
  target.location.hash = '#editors';
  target.dispatchEvent(new Event('hashchange'));
  expect(view.current).toBe('config');
});

test('the workspace tabs mount in the top bar tabs slot', async () => {
  const { createSSRApp, h } = await import('vue');
  const { renderToString } = await import('vue/server-renderer');
  const { default: TopBar } = await import('../src/shell/TopBar.vue');
  const app = createSSRApp({
    render: () =>
      h(
        TopBar,
        { view: 'sessions', connection: 'open' },
        { tabs: () => h('span', { 'data-testid': 'tabs-content' }, 'x') },
      ),
  });
  expect(await renderToString(app)).toMatch(
    /id="tabs"[^>]*><!--\[--><span data-testid="tabs-content"/,
  );
});

test('the workspace tabs show on the Sessions view only', () => {
  expect(showsWorkspaceTabs('sessions')).toBe(true);
  expect(showsWorkspaceTabs('editors')).toBe(false);
  expect(showsWorkspaceTabs('config')).toBe(false);
});
