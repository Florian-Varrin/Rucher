import { expect, test } from 'vite-plus/test';
import {
  createDrafts,
  draftLabel,
  landsHere,
  MAX_DRAFT_BYTES,
  MAX_DRAFTS,
  REMOVE_NOTICE,
  memoryStore,
  stillWritten,
  takesBack,
  withFallback,
} from '../src/chat/drafts.ts';
import type { PendingImage } from '../src/chat/images.ts';

const image = (id: string, bytes = 3): PendingImage => ({
  id,
  mediaType: 'image/png',
  data: 'QUJD',
  bytes,
});

test('drafts come back newest first, with their text and images', async () => {
  const drafts = createDrafts(memoryStore());
  expect(await drafts.push('s', { text: 'one', images: [] })).toBe('saved');
  expect(await drafts.push('s', { text: 'two', images: [image('a')] })).toBe('saved');
  expect(drafts.stacks.s!.map((draft) => draft.text)).toEqual(['one', 'two']);
  expect(await drafts.take('s')).toMatchObject({
    draft: {
      text: 'two',
      images: [{ id: 'a', mediaType: 'image/png', data: 'QUJD', bytes: 3 }],
    },
  });
  expect(await drafts.take('s')).toMatchObject({ draft: { text: 'one' } });
  expect(await drafts.take('s')).toBeUndefined();
});

test('a draft survives a reload: it is read again from the store, images as blobs', async () => {
  const store = memoryStore();
  await createDrafts(store).push('s/agent', { text: 'later', images: [image('a')] });
  const reloaded = createDrafts(store);
  await reloaded.open('s/agent');
  expect(reloaded.stacks['s/agent']).toMatchObject([
    { text: 'later', images: [{ id: 'a', data: 'QUJD' }] },
  ]);
  await reloaded.open('s');
  expect(reloaded.stacks.s).toEqual([]);
});

test('each conversation has its own stack, and an empty draft is not kept', async () => {
  const drafts = createDrafts(memoryStore());
  await drafts.push('s', { text: 'main', images: [] });
  await drafts.push('s/agent', { text: 'agent', images: [] });
  expect(await drafts.push('s', { text: '  ', images: [] })).toBe('empty');
  expect(await drafts.take('s/agent')).toMatchObject({ draft: { text: 'agent' } });
  expect(drafts.stacks.s).toHaveLength(1);
});

test('a stack holds at most 20 drafts and a total size', async () => {
  const drafts = createDrafts(memoryStore());
  for (let n = 0; n < MAX_DRAFTS; n++) {
    expect(await drafts.push('s', { text: `d${n}`, images: [] })).toBe('saved');
  }
  expect(await drafts.push('s', { text: 'over', images: [] })).toBe('count');
  const sized = createDrafts(memoryStore());
  expect(await sized.push('s', { text: 'a', images: [image('a', MAX_DRAFT_BYTES - 1)] })).toBe(
    'saved',
  );
  expect(await sized.push('s', { text: 'b', images: [image('b', 1)] })).toBe('size');
});

test('a double push cannot overrun the cap', async () => {
  const drafts = createDrafts(memoryStore());
  for (let n = 0; n < MAX_DRAFTS - 1; n++) await drafts.push('s', { text: `d${n}`, images: [] });
  const results = await Promise.all([
    drafts.push('s', { text: 'x', images: [] }),
    drafts.push('s', { text: 'y', images: [] }),
  ]);
  expect(results).toEqual(['saved', 'count']);
});

test('picking a draft sets what is written aside first, even on a full stack', async () => {
  const drafts = createDrafts(memoryStore());
  await drafts.push('s', { text: 'old', images: [] });
  const [old] = drafts.stacks.s!;
  const swapped = await drafts.swap('s', old!.id, { text: 'now', images: [] });
  expect(swapped).toMatchObject({ draft: { text: 'old' } });
  expect(drafts.stacks.s!.map((draft) => draft.text)).toEqual(['now']);
  expect(await drafts.swap('s', 999, { text: '', images: [] })).toEqual({
    problem: 'This draft is gone.',
  });

  for (let n = 0; n < MAX_DRAFTS - 1; n++) await drafts.push('s', { text: `d${n}`, images: [] });
  const target = drafts.stacks.s![0]!;
  expect(await drafts.swap('s', target.id, { text: 'written', images: [] })).toMatchObject({
    draft: { text: 'now' },
  });
  expect(drafts.stacks.s).toHaveLength(MAX_DRAFTS);
});

test('a draft is removed by id, and labelled by its first line and images', async () => {
  const drafts = createDrafts(memoryStore());
  await drafts.push('s', { text: 'a', images: [] });
  await drafts.push('s', { text: 'b', images: [] });
  await drafts.remove('s', drafts.stacks.s![0]!.id);
  expect(drafts.stacks.s!.map((draft) => draft.text)).toEqual(['b']);
  expect(draftLabel({ text: '\nfix the cache\nmore', images: [image('a'), image('b')] })).toBe(
    'fix the cache · 2 images',
  );
  expect(draftLabel({ text: '', images: [image('a')] })).toBe('1 image');
  expect(draftLabel({ text: 'x'.repeat(80), images: [] })).toMatch(/…$/);
});

test('memory takes over only when the disk cannot be read; a failed write is shown, not hidden', async () => {
  const disk = memoryStore();
  let reads = true;
  let writes = true;
  const flaky = {
    list: (target: string) => (reads ? disk.list(target) : Promise.reject(new Error('gone'))),
    add: (draft: Parameters<typeof disk.add>[0]) =>
      writes ? disk.add(draft) : Promise.reject(new Error('quota')),
    remove: (id: number) => disk.remove(id),
  };
  const drafts = createDrafts(withFallback(flaky, memoryStore()));
  expect(await drafts.push('s', { text: 'a', images: [] })).toBe('saved');
  writes = false;
  expect(await drafts.push('s', { text: 'b', images: [] })).toBe('failed');
  expect(drafts.stacks.s!.map((draft) => draft.text)).toEqual(['a']);
  expect(await disk.list('s')).toHaveLength(1);

  writes = true;
  reads = false;
  await drafts.open('t');
  expect(await drafts.push('t', { text: 'c', images: [] })).toBe('saved');
  expect(await disk.list('t')).toEqual([]);
  expect(drafts.stacks.t![0]!.id).toBeLessThan(0);
});

test('a save only clears the composer when nothing changed meanwhile', () => {
  const images = ['a'];
  const saved = { key: 's', text: 'hi', images };
  expect(stillWritten(saved, { key: 's', text: 'hi', images: ['a'] })).toBe(true);
  expect(stillWritten(saved, { key: 's', text: 'hi', images: ['a', 'b'] })).toBe(false);
  expect(stillWritten(saved, { key: 's', text: 'hi there', images })).toBe(false);
  expect(stillWritten(saved, { key: 's/a', text: 'hi', images })).toBe(false);
  expect(stillWritten(saved, { key: null, text: 'hi', images })).toBe(false);
  expect(stillWritten(saved, { key: 's', text: 'hi', images: ['b'] })).toBe(false);
});

function failingStore(failing: { add: boolean; remove: boolean }) {
  const disk = memoryStore();
  return {
    disk,
    store: {
      list: (target: string) => disk.list(target),
      add: (draft: Parameters<typeof disk.add>[0]) =>
        failing.add ? Promise.reject(new Error('quota')) : disk.add(draft),
      remove: (id: number) => (failing.remove ? Promise.reject(new Error('io')) : disk.remove(id)),
    },
  };
}

test('a failed removal is shown and keeps the draft', async () => {
  const failing = { add: false, remove: false };
  const { disk, store } = failingStore(failing);
  const drafts = createDrafts(store);
  await drafts.push('s', { text: 'a', images: [] });
  await drafts.push('s', { text: 'b', images: [] });
  failing.remove = true;
  expect(await drafts.take('s')).toEqual({ problem: REMOVE_NOTICE });
  expect(await drafts.remove('s', drafts.stacks.s![0]!.id)).toBe(REMOVE_NOTICE);
  const swapped = await drafts.swap('s', drafts.stacks.s![0]!.id, { text: 'now', images: [] });
  expect(swapped).toEqual({ problem: REMOVE_NOTICE });
  expect(drafts.stacks.s!.map((draft) => draft.text)).toEqual(['a', 'b']);
  expect(await disk.list('s')).toHaveLength(2);
});

test('a picked draft is never lost when what is written cannot be set aside', async () => {
  const failing = { add: false, remove: false };
  const { store } = failingStore(failing);
  const drafts = createDrafts(store);
  await drafts.push('s', { text: 'old', images: [] });
  failing.add = true;
  const swapped = await drafts.swap('s', drafts.stacks.s![0]!.id, { text: 'now', images: [] });
  expect(swapped).toMatchObject({
    draft: { text: 'old' },
    problem: 'The draft could not be saved.',
  });
  expect(drafts.stacks.s).toEqual([]);

  failing.add = false;
  await drafts.push('s', { text: 'kept', images: [] });
  const [kept] = drafts.stacks.s!;
  failing.add = true;
  expect(await drafts.swap('s', kept!.id, { text: 'now', images: [] })).toMatchObject({
    draft: { text: 'kept' },
  });
});

test('a draft taken for a conversation left meanwhile goes back to its own stack, even full', async () => {
  const drafts = createDrafts(memoryStore());
  for (let i = 0; i < MAX_DRAFTS; i++) await drafts.push('s1', { text: `d${i}`, images: [] });
  const swapped = await drafts.swap('s1', drafts.stacks.s1![0]!.id, { text: 'typed', images: [] });
  if (!('draft' in swapped)) throw new Error('not swapped');
  expect(await landsHere(drafts, 's1', 's1', swapped.draft)).toEqual({ here: true });
  expect(await landsHere(drafts, 's1', 's2', swapped.draft)).toEqual({ here: false });
  expect(drafts.stacks.s1!.map((draft) => draft.text)).toContain('d0');
  expect(drafts.stacks.s1!.map((draft) => draft.text)).toContain('typed');
  expect(drafts.stacks.s2).toBeUndefined();
});

test('reopening takes the only draft, and leaves several to choose from', async () => {
  const drafts = createDrafts(memoryStore());
  expect(await drafts.reopen('s')).toBeUndefined();
  await drafts.push('s', { text: 'one', images: [] });
  await drafts.push('s', { text: 'two', images: [] });
  expect(await drafts.reopen('s')).toBe('several');
  expect(drafts.stacks.s).toHaveLength(2);
  await drafts.take('s');
  expect(await drafts.reopen('s')).toMatchObject({ draft: { text: 'one' } });
  expect(drafts.stacks.s).toEqual([]);
});

test('the field takes a refused message back only where it left it empty', () => {
  expect(takesBack('s', { key: 's', text: '' })).toBe(true);
  expect(takesBack('s', { key: 's', text: 'new' })).toBe(false);
  expect(takesBack('s', { key: 's/agent', text: '' })).toBe(false);
  expect(takesBack('s', { key: null, text: '' })).toBe(false);
});
