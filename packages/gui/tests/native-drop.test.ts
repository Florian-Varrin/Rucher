import { expect, test, vi } from 'vite-plus/test';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { memoryTransportPair } from '@rucher/protocol';
import ComposerPane from '../src/chat/ComposerPane.vue';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import LaunchProposal from '../src/launch/LaunchProposal.vue';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { routeDrop } from '../src/platform/native-files.ts';
import type { Platform } from '../src/platform/index.ts';
import type { DropPoint } from '../src/platform/platform.ts';
import References from '../src/references/References.vue';
import { createReferences } from '../src/references/store.ts';
import { OPEN_WINDOWS } from '../src/ui/windows.ts';

const SESSION = '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11';

function droppingPlatform() {
  const listeners: ((paths: string[], at?: DropPoint) => void)[] = [];
  const platform: Platform = {
    id: 'tauri',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    onDrop(listener) {
      listeners.push(listener);
      return () => {};
    },
  };
  return {
    platform,
    drop: (paths: string[], at?: DropPoint) => listeners.forEach((listener) => listener(paths, at)),
  };
}

const DROPPED = ['/docs/a.md', '/shots/b.png'];

test('images go to the composer, documents to an open proposal else to the references', () => {
  expect(routeDrop(DROPPED, true)).toEqual({
    images: ['/shots/b.png'],
    proposal: ['/docs/a.md'],
    references: [],
  });
  expect(routeDrop(DROPPED, false)).toEqual({
    images: ['/shots/b.png'],
    proposal: [],
    references: ['/docs/a.md'],
  });
});

test('a native drop attaches to an open proposal, and the references leave it alone', async () => {
  const { platform, drop } = droppingPlatform();
  const desk = createDesk(platform);
  await desk.start();
  const launcher = createLauncher();
  const references = createReferences();
  const add = vi.spyOn(references, 'drop').mockResolvedValue(undefined);
  await renderToString(createSSRApp(LaunchProposal, { desk, chat: createChat(), launcher }));
  await renderToString(createSSRApp(References, { desk, references, launcher }));
  desk.select({ session: SESSION, agent: null });

  drop(DROPPED);
  expect(add).toHaveBeenCalledWith(['/docs/a.md']);
  expect(launcher.state.form.attachments).toEqual([]);

  add.mockClear();
  await launcher.open(SESSION, 'shop', {});
  drop(DROPPED);
  expect(add).not.toHaveBeenCalled();
  expect(launcher.state.form.attachments).toEqual([{ type: 'doc', path: '/docs/a.md' }]);
  drop(DROPPED);
  expect(launcher.state.form.attachments).toHaveLength(1);
  desk.stop();
});

test('a drop taken where it lands is kept from the composer and the references', async () => {
  const { platform, drop } = droppingPlatform();
  const desk = createDesk(platform);
  await desk.start();
  const launcher = createLauncher();
  const references = createReferences();
  const add = vi.spyOn(references, 'drop').mockResolvedValue(undefined);
  const read = vi.fn(() => Promise.reject(new Error('not read')));
  platform.readImage = read;
  const windows = {
    modal: () => false,
    other: () => false,
    takesDrops: (at?: DropPoint) => at?.x === 1,
  };
  const target = { session: SESSION, agent: null };
  const composer = createSSRApp(ComposerPane, {
    desk,
    chat: createChat(),
    launcher,
    references,
    session: null,
    target,
    thread: undefined,
    targetName: 'main',
    recipient: 'main',
    interactive: false,
    served: true,
    running: false,
    attach: () => Promise.resolve(),
  });
  const list = createSSRApp(References, { desk, references, launcher });
  for (const app of [composer, list]) await renderToString(app.provide(OPEN_WINDOWS, windows));
  desk.select(target);

  drop(DROPPED, { x: 1, y: 0 });
  expect(add).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();

  drop(DROPPED, { x: 500, y: 0 });
  expect(add).toHaveBeenCalledWith(['/docs/a.md']);
  await vi.waitFor(() => expect(read).toHaveBeenCalledWith('/shots/b.png'));
  desk.stop();
});
