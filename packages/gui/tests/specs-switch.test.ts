// @vitest-environment happy-dom
import { nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createSpecs } from '../src/specs/store.ts';
import { mountPanel } from './specs-panel.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

interface Asked {
  workspace: string;
  session: string;
}

// Names its one line after what was asked; a call waits for `gate`.
function mounted() {
  const server = { gate: Promise.resolve(), refused: '' };
  const specs = createSpecs();
  specs.attach({
    on: () => () => {},
    request: async (method: string, { workspace, session }: Asked) => {
      const { gate, refused } = server;
      await gate;
      if (method === refused) throw new Error(`refused ${method}`);
      if (method === 'spec.summary') {
        return { attachedHere: 1, fromWorkspace: 0, detachedFromHere: 0 };
      }
      const line = {
        folder: '/specs',
        indexFile: 'rucher-index.yaml',
        name: `${workspace} ${session}`,
        place: { level: 'session', session },
        actions: ['detach'],
      };
      return { folders: [{ path: '/specs' }], groups: [{ id: 'session', lines: [line] }] };
    },
  } as unknown as Parameters<typeof specs.attach>[0]);
  const panel = mountPanel(specs);
  cleanups.push(panel.unmount);
  const shows = (name: string) =>
    vi.waitFor(() =>
      expect(panel.element.querySelector('[data-testid="specs-row"] b')?.textContent).toBe(name),
    );
  const held = () => {
    let release = () => {};
    server.gate = new Promise((resolve) => (release = resolve));
    return () => {
      server.gate = Promise.resolve();
      release();
    };
  };
  return { ...panel, server, specs, shows, held };
}

test('a switch of workspace and session reads the new place', async () => {
  const { props, shows } = mounted();
  await shows('shop shop-cache');
  props.workspace = 'blog';
  props.session = 'posts';
  await shows('blog posts');
});

test('a switch during a load reads the new session', async () => {
  const { props, shows, held } = mounted();
  await shows('shop shop-cache');
  const release = held();
  props.session = 'one';
  await nextTick();
  props.session = 'two';
  await nextTick();
  release();
  await shows('shop two');
});

test('a list refused after a switch says why', async () => {
  const { props, server, shows, testid } = mounted();
  await shows('shop shop-cache');
  server.refused = 'spec.list';
  props.session = 'other';
  await vi.waitFor(() => expect(testid('specs-error').textContent).toContain('refused spec.list'));
});

test('what one session was refused is not said in the next', async () => {
  const { props, server, specs, shows, held } = mounted();
  await shows('shop shop-cache');
  const release = held();
  server.refused = 'spec.attach';
  const attached = specs.attachFolder('/x', { level: 'workspace' });
  server.refused = '';
  props.session = 'other';
  await nextTick();
  release();
  expect(await attached).toBe(false);
  await shows('shop other');
  expect(specs.state.error).toBeNull();
});

test('what one session launched is not said in the next', async () => {
  const { props, specs, shows, held } = mounted();
  await shows('shop shop-cache');
  const release = held();
  const launched = specs.index('shop-cache', { folder: '/x' });
  props.session = 'other';
  await nextTick();
  release();
  await launched;
  expect(specs.state.started).toBeNull();
  await shows('shop other');
});

test('the buttons say which spec they act on', async () => {
  const { shows, testid, click } = mounted();
  await shows('shop shop-cache');
  await click('specs-line');
  expect(testid('specs-detach').getAttribute('aria-label')).toBe('Detach: shop shop-cache');
});
