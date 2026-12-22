import { afterEach, expect, test } from 'vite-plus/test';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createFolds, folds, FOLDS_KEY } from '../src/chat/folds.ts';
import ToolGroup from '../src/chat/ToolGroup.vue';
import WorkBlock from '../src/chat/WorkBlock.vue';
import type { WorkItem } from '../src/chat/thread.ts';
import type { ToolCall } from '../src/chat/tools.ts';

function memory(initial?: string) {
  const data = new Map<string, string>(initial ? [[FOLDS_KEY, initial]] : []);
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

afterEach(() => {
  if (folds.open.thoughts) folds.toggle('thoughts');
  if (folds.open.tools) folds.toggle('tools');
});

test('the folds are closed at first, kept per kind, and survive a broken value', () => {
  const storage = memory();
  const kept = createFolds(storage);
  expect(kept.open).toEqual({ thoughts: false, tools: false });
  kept.toggle('tools');
  expect(createFolds(storage).open).toEqual({ thoughts: false, tools: true });
  for (const broken of ['{', '7', 'null', '{"tools":"yes"}']) {
    expect(createFolds(memory(broken)).open).toEqual({ thoughts: false, tools: false });
  }
  expect(createFolds(undefined).open.tools).toBe(false);
});

const call = (id: string): ToolCall =>
  ({ id, status: 'done', line: `Read ${id}`, category: 'read', raw: { path: id } }) as never;

test('every tool group opens together, apart from the thoughts', async () => {
  const waiting = () => false;
  const work = {
    kind: 'work',
    id: 'w',
    thoughts: [{ text: 'Look first.', durationMs: 1000 }],
    tools: [call('a.ts')],
  } as unknown as WorkItem;
  const render = async () =>
    (await renderToString(createSSRApp(WorkBlock, { work, waiting }))) +
    (await renderToString(createSSRApp(ToolGroup, { tools: [call('b.ts')], waiting })));
  expect((await render()).match(/tool-group-calls/g)).toBeNull();
  folds.toggle('tools');
  let html = await render();
  expect(html.match(/tool-group-calls/g)).toHaveLength(2);
  expect(html).not.toMatch(/<details[^>]* open/);
  folds.toggle('thoughts');
  html = await render();
  expect(html).toMatch(/<details[^>]* open/);
});
