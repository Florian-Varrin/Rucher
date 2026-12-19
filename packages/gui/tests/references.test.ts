import { expect, test } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { droppedPaths, pathsFromUriList } from '../src/references/paths.ts';
import { createReferences } from '../src/references/store.ts';

const SESSION = '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11';

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('timed out');
}

test('a drop gives the paths of its file URLs, else the count of files without one', () => {
  expect(
    pathsFromUriList(
      '# from a file manager\r\nfile:///home/dev/docs/My%20spec.md\nfile:///C:/docs/b.md\nhttps://x.dev/a.md\nfile://host/share/c.md',
    ),
  ).toEqual(['/home/dev/docs/My spec.md', 'C:/docs/b.md']);
  const files = { length: 2 } as FileList;
  expect(droppedPaths({ getData: () => '', files })).toEqual({ paths: [], unnamed: 2 });
  expect(droppedPaths({ getData: () => 'file:///a.md', files })).toEqual({
    paths: ['/a.md'],
    unnamed: 0,
  });
});

test('the session references follow ref.add and ref.remove through the feed', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const references = createReferences();
  references.attach(rpc);
  await references.show(SESSION);
  const paths = () => references.state.references.map((reference) => reference.path);
  expect(paths()).toEqual(['/home/dev/src/shop-api/docs/cache.md']);

  await references.add(['/home/dev/src/shop-api/docs/ttl.md']);
  expect(paths()).toEqual([
    '/home/dev/src/shop-api/docs/cache.md',
    '/home/dev/src/shop-api/docs/ttl.md',
  ]);
  await references.remove(4);
  await until(() => paths().length === 1);
  expect(paths()).toEqual(['/home/dev/src/shop-api/docs/ttl.md']);

  await references.remove(99);
  expect(references.state.error).toBe('No reference 99');
});
