// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import QueuedMessages from '../src/chat/QueuedMessages.vue';
import type { QueuedMessage } from '../src/chat/thread.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

async function show(
  states: QueuedMessage['state'][],
  props: { session?: boolean; running?: boolean; held?: boolean; picked?: string } = {},
) {
  const messages = states.map((state, index) => ({
    id: `m${index}`,
    text: `text ${index}`,
    state,
  }));
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () => h(QueuedMessages, { messages, name: 'shop', ...props }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await nextTick();
  const all = (id: string) =>
    [...host.querySelectorAll(`[data-testid="${id}"]`)].map((node) => node.textContent?.trim());
  return { states: () => all('queued-state'), all };
}

const turn = { session: true, running: true };

test('the first queued message goes when the turn ends', async () => {
  const { states } = await show(['queued'], turn);
  expect(states()).toEqual(['Goes when this turn ends']);
});

test('each next one goes after the one above', async () => {
  const { states } = await show(['queued', 'queued', 'queued'], turn);
  expect(states()).toEqual([
    'Goes when this turn ends',
    'Goes after the one above',
    'Goes after the one above',
  ]);
});

test('a forced message joins the turn, so the next one still goes when it ends', async () => {
  const { states } = await show(['forced', 'queued', 'queued'], turn);
  expect(states()).toEqual([
    'Sending after this call',
    'Goes when this turn ends',
    'Goes after the one above',
  ]);
});

test('a held queue says so once, its messages only queued', async () => {
  const { states, all } = await show(['queued', 'queued'], { session: true, running: false });
  expect(all('queued-title')).toEqual(['On hold · your next message goes first, these follow']);
  expect(states()).toEqual(['Queued', 'Queued']);
});

test('a queue held during a turn does not promise its end', async () => {
  const { states, all } = await show(['queued', 'queued'], { ...turn, held: true });
  expect(all('queued-title')).toEqual(['On hold · your next message goes first, these follow']);
  expect(states()).toEqual(['Queued', 'Queued']);
});

test("an agent's messages are only queued", async () => {
  const { states } = await show(['queued', 'queued'], { running: true });
  expect(states()).toEqual(['Queued', 'Queued']);
});

test('the picked message is announced with when it goes', async () => {
  const { all } = await show(['queued', 'queued'], { ...turn, picked: 'm1' });
  expect(all('queued-announced')).toEqual(['2 of 2, goes after the one above: text 1']);
});

test('an impossible moment is greyed with its reason, and choosing it does nothing', async () => {
  const chosen: string[] = [];
  const reason = 'This harness cannot add a message to a running turn';
  const host = document.body.appendChild(document.createElement('div'));
  const message: QueuedMessage = {
    id: 'm0',
    text: 'text',
    state: 'queued',
    timing: {
      chosen: 'turn',
      next: 'now',
      options: [
        { moment: 'turn', label: 'After turn' },
        { moment: 'call', label: 'After this call', unavailable: reason },
        { moment: 'now', label: 'Now' },
      ],
    },
  };
  const app = createApp({
    render: () =>
      h(QueuedMessages, {
        messages: [message],
        name: 'shop',
        ...turn,
        onChoose: (_: string, moment: string) => chosen.push(moment),
      }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await nextTick();
  const greyed = host.querySelector<HTMLButtonElement>('[data-testid="queued-call"]')!;
  expect(greyed.getAttribute('aria-disabled')).toBe('true');
  expect(greyed.title).toBe(reason);
  expect(document.getElementById(greyed.getAttribute('aria-describedby')!)?.textContent).toBe(
    reason,
  );
  greyed.click();
  host.querySelector<HTMLButtonElement>('[data-testid="queued-now"]')!.click();
  expect(chosen).toEqual(['now']);
});

test('the hint promises no taking back of images this client does not hold', async () => {
  const hint = async (session: boolean, imageCount?: number) => {
    const host = document.body.appendChild(document.createElement('div'));
    const message: QueuedMessage = { id: 'm0', text: 'text', state: 'queued', imageCount };
    const app = createApp({
      render: () => h(QueuedMessages, { messages: [message], name: 'shop', session, picked: 'm0' }),
    });
    app.mount(host);
    cleanups.push(() => {
      app.unmount();
      host.remove();
    });
    await nextTick();
    return host.querySelector('[data-testid="queued-hint"]')!.textContent;
  };
  expect(await hint(false)).toContain('Enter takes it back');
  expect(await hint(true, 1)).toContain('Enter edits');
  expect(await hint(false, 1)).not.toContain('Enter');
});

const notice = {
  title: 'From job-branch',
  text: 'You told it something that concerns this session.',
  details: { label: 'What was passed on', text: 'the words' },
  removal: 'Removed, this session is never told.',
};

function wake(next?: 'now'): QueuedMessage {
  return {
    id: 'w',
    text: 'raw',
    label: 'Session woken up · job-branch passed your message on',
    notice,
    state: 'queued',
    timing: {
      chosen: 'turn',
      ...(next ? { next } : {}),
      options: [
        { moment: 'turn', label: 'After turn' },
        { moment: 'call', label: 'After this call', unavailable: 'no' },
        { moment: 'now', label: 'Now', ...(next ? {} : { unavailable: 'no' }) },
      ],
    },
  };
}

async function mount(messages: QueuedMessage[], props: Record<string, unknown> = {}) {
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () => h(QueuedMessages, { messages, name: 'shop', ...turn, ...props }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await nextTick();
  return host;
}

const buttons = (row: Element) =>
  [...row.querySelectorAll('.moment')].map((button) => button.textContent?.trim());

test("a server's message says what it is, with no button when there is no choice", async () => {
  const host = await mount([wake()]);
  expect(host.querySelector('[data-testid="queued-from"]')!.textContent).toBe('From job-branch');
  expect(host.querySelector('[data-testid="queued-said"]')!.textContent).toBe(notice.text);
  expect(host.querySelector('[data-testid="queued-state"]')).toBeNull();
  expect(host.querySelector('.when')).toBeNull();
  const details = host.querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')!.textContent).toBe('What was passed on');
  expect(details.querySelector('pre')!.textContent).toBe('the words');
  const remove = host.querySelector('[data-testid="queued-cancel"]')!;
  expect(remove.getAttribute('aria-label')).toBe('Remove: From job-branch');
  expect(
    document.getElementById(remove.getAttribute('aria-describedby')!)!.textContent?.trim(),
  ).toBe(notice.removal);
});

test('on hold, it offers to send it now, and nothing else', async () => {
  const chosen: string[] = [];
  const host = await mount([wake('now')], {
    running: false,
    onChoose: (_: string, moment: string) => chosen.push(moment),
  });
  expect(buttons(host)).toEqual(['Now']);
  host.querySelector<HTMLButtonElement>('[data-testid="queued-now"]')!.click();
  expect(chosen).toEqual(['now']);
});

test('beside a typed message, which keeps all its buttons', async () => {
  const { label: _label, notice: _notice, ...rest } = wake('now');
  const typed: QueuedMessage = { ...rest, id: 't', text: 'mine' };
  const host = await mount([typed, wake()], { picked: 'w' });
  const [first, second] = host.querySelectorAll('[data-testid="queued-message"]');
  expect(buttons(first!)).toEqual(['After turn', 'After this call', 'Now']);
  expect(first!.querySelector('[data-testid="queued-state"]')!.textContent).toBe(
    'Goes when this turn ends',
  );
  expect(buttons(second!)).toEqual([]);
  expect(host.querySelector('[data-testid="queued-announced"]')!.textContent).toBe(
    `2 of 2, From job-branch. ${notice.text}`,
  );
  const hint = host.querySelector('[data-testid="queued-hint"]')!.textContent;
  expect(hint).toContain(notice.removal);
  expect(hint).not.toContain('Ctrl+Enter');
});

test('the row picked from the field is scrolled into view', async () => {
  const scrolled: (string | undefined)[] = [];
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
    this: Element,
  ) {
    scrolled.push(this.textContent?.match(/text \d/)?.[0]);
  });
  cleanups.push(() => spy.mockRestore());
  const props = reactive<{ session: boolean; running: boolean; picked?: string }>({ ...turn });
  await show(['queued', 'queued'], props);
  props.picked = 'm1';
  await nextTick();
  expect(scrolled).toEqual(['text 1']);
});
