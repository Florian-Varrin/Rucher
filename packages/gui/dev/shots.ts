import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type Cue, cuePath, TEXTS } from './mockup.ts';

// Plays the mockup's scenario in the app, by keyboard, and takes each state at both of its sizes:
// app-<state>-<width>.png in --out. --no-vim leaves vim off.

interface Locator {
  getByText(text: string): Locator;
  count(): Promise<number>;
  first(): Locator;
  filter(options: { hasText: string }): Locator;
  click(): Promise<void>;
  focus(): Promise<void>;
  waitFor(options?: { state?: 'visible' | 'hidden'; timeout?: number }): Promise<void>;
  count(): Promise<number>;
}

interface Page {
  goto(url: string): Promise<unknown>;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  on(event: 'console', listener: (message: { type(): string; text(): string }) => void): void;
  addInitScript(script: string): Promise<void>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  screenshot(options: { path: string }): Promise<unknown>;
  evaluate(script: string): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  locator(selector: string): Locator;
  getByRole(role: string): Locator;
  getByText(text: string): Locator;
  getByTestId(id: string): Locator;
  keyboard: { press(key: string): Promise<void>; type(text: string): Promise<void> };
}

interface Browser {
  newPage(options: { viewport: { width: number; height: number } }): Promise<Page>;
  close(): Promise<void>;
}

const { values } = parseArgs({
  options: { out: { type: 'string' }, 'no-vim': { type: 'boolean', default: false } },
});
if (!values.out) throw new Error('usage: node dev/shots.ts --out <directory> [--no-vim]');
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const vim = !values['no-vim'];

const gui = join(dirname(fileURLToPath(import.meta.url)), '..');
// Playwright comes with the MCP server the package already has.
const require = createRequire(
  createRequire(join(gui, 'package.json')).resolve('@playwright/mcp/package.json'),
);
const { chromium } = require('playwright-core') as {
  chromium: { launch(options: { channel: string }): Promise<Browser> };
};

const SIZES = [
  [1600, 950],
  [1280, 700],
] as const;

const stack = spawn(process.execPath, ['dev/agent.ts', '--mockup'], {
  cwd: gui,
  stdio: ['ignore', 'pipe', 'ignore'],
});

function started(): Promise<{ url: string; home: string }> {
  return new Promise((done, fail) => {
    let url = '';
    stack.once('exit', (code) => fail(new Error(`the dev server exited (${code})`)));
    createInterface({ input: stack.stdout! }).on('line', (line) => {
      url = /^seeded: (\S+)/.exec(line)?.[1] ?? url;
      const home = /^home: (\S+)/.exec(line)?.[1];
      if (home) done({ url, home });
    });
  });
}

let browser: Browser | undefined;
let current: Page | undefined;
try {
  const { url, home } = await started();
  mkdirSync(dirname(cuePath(home, 'never')), { recursive: true });
  const cue = (name: Cue) => writeFileSync(cuePath(home, name), '');

  browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  current = page;
  page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) console.error(message.text());
  });
  await page.addInitScript(`localStorage.setItem('rucher.gui.workspaces', JSON.stringify(
    { open: ['mycity', 'api-craft'], active: 'mycity', selected: {} }))`);
  await page.goto(url);

  const pause = (ms = 600) => page.waitForTimeout(ms);
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      await page.keyboard.press(key);
      await pause(150);
    }
  };
  const type = async (text: string) => {
    await page.keyboard.type(text);
    await pause(200);
  };
  const appears = (text: string) => page.getByText(text).first().waitFor({ timeout: 20_000 });
  const item = () => page.getByTestId('item-dock').waitFor({ timeout: 20_000 });
  const shot = async (name: string) => {
    await pause();
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await pause(300);
      await page.screenshot({ path: join(out, `app-${name}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1600, height: 950 });
    await pause(200);
    console.log(name);
  };
  // Opens the last lines of a kind from the keyboard, then gives the field back the focus.
  const toggleLines = async (...fromLast: number[]) => {
    for (const back of fromLast) {
      await press('Alt+i');
      for (let step = 0; step < back; step++) await press('Alt+ArrowUp');
      await press('Enter');
    }
    await press('Alt+i');
  };

  await page.getByRole('treeitem').filter({ hasText: 'video-encoding' }).first().click();
  await appears('api-audit is reviewing');
  await press('Alt+i');
  if (vim) await press('Alt+v');
  await shot('start');

  await type(TEXTS.plan);
  await press('Enter');
  await pause(800);
  await type(TEXTS.poster);
  await press('Enter');
  await shot('queue');
  await press('Control+Enter');
  await shot('sending');
  await appears('Thought for');
  cue('tools');
  await appears('On it.');
  await appears('nuxt-player is planning');
  await shot('turn');
  // From the last line up: the job line, the tool line, the thought.
  await toggleLines(3, 2);
  await shot('tools-open');
  // The open tool line has one line per call below it.
  await toggleLines(10, 3);

  cue('questions');
  cue('findings');
  await appears('has 2 questions');
  await appears('found a blocking issue');
  await pause(800);
  await shot('thread');
  await toggleLines(1);
  await shot('event-open');
  await toggleLines(1);

  await type(TEXTS.draft);
  cue('permission');
  await appears('4 waiting on you');
  await shot('permission-arrives');

  // The server lists permissions first: Alt+N again reaches the first question.
  await press('Alt+n');
  await item();
  await shot('item-permission');
  await press('Alt+n');
  await appears('Which player for the streaming videos?');
  await shot('item');
  await press('Enter');
  await appears('Where should the player go?');
  if ((await page.getByTestId('item-dock').getByText('i to write').count()) > 0) await press('i');
  await type('In the product layout, not in the page');
  await shot('item-free');
  await press('Enter');
  // The rest of the series, in the order the server opens it.
  const left = new Set(['permission', 'finding', 'plan']);
  while (left.size > 0) {
    await pause(1500);
    const text = String(
      await page.evaluate(`document.querySelector('[data-testid=item-dock]')?.textContent ?? ''`),
    );
    if (!text) {
      await press('Alt+n');
    } else if (left.has('permission') && text.includes('pnpm test:e2e')) {
      left.delete('permission');
      await press('Enter');
    } else if (left.has('finding') && text.includes('clears the cache')) {
      left.delete('finding');
      await shot('item-finding');
      await press('Enter');
    } else if (left.has('plan') && text.includes('Approve')) {
      left.delete('plan');
      await shot('item-plan');
      await press('Control+o');
      await appears('A single step: one agent is enough.');
      await shot('plan');
      await press('e');
      await pause(800);
      await shot('plan-edit');
      await press(...(vim ? ['Escape', 'G', 'o'] : ['Control+End', 'Enter']));
      await type('Keep the poster image until the first frame.');
      await press('Control+s');
      await pause(1500);
      await shot('plan-saved');
      await press('Escape');
      await pause(500);
      await press('Enter');
    } else {
      throw new Error(`unexpected item with ${[...left].join(', ')} left: ${text}`);
    }
  }
  await pause(2500);
  await shot('approved');

  await press('Alt+i');
  await type('ile, the player has to stay light.');
  await press('Enter');
  await appears('I made that clear to nuxt-player.');
  await shot('sent');
  await toggleLines(4);
  await shot('reply-open');
  await toggleLines(4);

  await type(TEXTS.colors);
  await page.evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    context.fillStyle = '#1F3B59';
    context.fillRect(0, 0, 320, 180);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'player-mockup.png', { type: 'image/png' }));
    document.activeElement.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  })()`);
  await pause(800);
  await shot('image-draft');
  if (vim) {
    await press('Escape');
    await shot('vim-normal');
  }
  await press('Control+s');
  await shot('draft-set-aside');
  // Esc left vim in normal mode.
  if (vim) await press('i');
  await type(TEXTS.relay);
  await shot('addressee');
  await press('Enter');
  await pause(1500);
  await shot('draft');
  await press('Control+s');
  await shot('draft-reopened');
  await press('Enter');
  await appears('will follow its colors.');
  await shot('image-sent');

  await press('Control+k');
  await type('Focus the jobs panel');
  await press('Enter');
  for (let row = 0; row < 20; row++) {
    const focused = await page.evaluate(
      `document.activeElement.closest('[data-testid^=agent-]')?.dataset.testid ?? ''`,
    );
    if (focused === 'agent-nuxt-player') break;
    await press('ArrowDown');
  }
  await press('Enter');
  await appears('Safari doesn’t need it.');
  await shot('agent');
  await press('Escape');

  cue('applied');
  await appears('waiting on you');
  await pause(1500);
  await press('Alt+i');
  await shot('finished');
  await press('Alt+n');
  await item();
  await shot('item-apply');
  await press('Enter');
  await pause(2500);
  await shot('applied');

  await press('Alt+s', 'Alt+d');
  await shot('hidden');
  await press('Alt+s', 'Alt+d');

  stack.kill('SIGUSR2');
  await pause(5000);
  await shot('detached');
} catch (error) {
  await current?.screenshot({ path: join(out, 'app-failure.png') });
  throw error;
} finally {
  await browser?.close();
  await new Promise<void>((done) => {
    if (stack.exitCode !== null) return done();
    stack.once('exit', () => done());
    stack.kill('SIGTERM');
  });
}
