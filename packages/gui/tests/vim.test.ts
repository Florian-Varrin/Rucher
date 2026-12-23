import { expect, test } from 'vite-plus/test';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import TextEditor from '../src/ui/TextEditor.vue';
import { escGuard } from '../src/ui/codemirror.ts';
import { createVim, VIM_KEY } from '../src/ui/vim.ts';

function memory(initial?: string) {
  const data = new Map<string, string>(initial ? [[VIM_KEY, initial]] : []);
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

test('the vim store reads and persists the one global toggle', () => {
  const storage = memory('on');
  const vim = createVim(storage);
  expect(vim.on).toBe(true);
  vim.toggle();
  expect(vim.on).toBe(false);
  expect(storage.data.get(VIM_KEY)).toBe('off');
  expect(createVim(memory()).on).toBe(false);
  expect(createVim(undefined).on).toBe(false);
});

test('the text editor renders a host for the shared field', async () => {
  const html = await renderToString(
    createSSRApp(TextEditor, { modelValue: '', label: 'Mission', testid: 'x' }),
  );
  expect(html).toContain('text-editor');
});

test('the Esc guard prevents only the Esc it kept, never a later key', () => {
  const key = (k: string) => {
    let prevented = false;
    return {
      key: k,
      preventDefault: () => void (prevented = true),
      get prevented() {
        return prevented;
      },
    } as unknown as KeyboardEvent & { prevented: boolean };
  };
  const guard = escGuard();
  const kept = key('Escape');
  guard.arm(kept, true);
  // vim handled the Esc and stopped its propagation: settle never ran for it.
  const typed = key('x');
  guard.arm(typed, false);
  guard.settle(typed);
  expect(typed.prevented).toBe(false);
  const again = key('Escape');
  guard.arm(again, true);
  guard.settle(again);
  expect(again.prevented).toBe(true);
  const closing = key('Escape');
  guard.arm(closing, false);
  guard.settle(closing);
  expect(closing.prevented).toBe(false);
});

test('the vim mode is the one of the field that has the focus', () => {
  const vim = createVim(undefined);
  const composer = {};
  const answer = {};
  expect(vim.mode).toBeNull();
  vim.report(composer, 'insert');
  vim.report(answer, 'normal');
  vim.report(composer, null);
  expect(vim.mode).toBe('normal');
  vim.report(answer, null);
  expect(vim.mode).toBeNull();
});
