// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import Markdown from '../src/chat/Markdown.vue';

const SOURCE = 'Run this:\n\n```sh\nfind . -name "*.tmp" \\\n  -exec rm {} +\n```\n\nThen `ls`.';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mounted(writeText: (text: string) => Promise<void>) {
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const root = document.createElement('div');
  createApp({ render: () => h(Markdown, { text: SOURCE }) }).mount(root);
  return [...root.querySelectorAll<HTMLButtonElement>('[data-testid="copy-code"]')];
}

test('a code block copies its exact text, says so, then offers it again', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn(() => Promise.resolve());
  const buttons = mounted(writeText);
  expect(buttons).toHaveLength(1);
  buttons[0]!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(writeText).toHaveBeenCalledExactlyOnceWith('find . -name "*.tmp" \\\n  -exec rm {} +');
  expect(buttons[0]!.textContent).toContain('Copied');
  await vi.advanceTimersByTimeAsync(1_500);
  await nextTick();
  expect(buttons[0]!.textContent!.trim()).toBe('Copy');
});

test('a refused copy is not said to be copied', async () => {
  const [button] = mounted(() => Promise.reject(new Error('denied')));
  button!.click();
  await vi.waitFor(() => expect(button!.textContent!.trim()).toBe('Not copied'));
});
