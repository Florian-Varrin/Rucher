import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

// Takes the plan of `graph-path.ts` from its approval to its commit, in headless Chromium, by
// keyboard only, and checks where the focus is after each key. Starts its own dev server.
//
//   node dev/graph-keys.ts [--reload] [--restart] [--narrow] [--light] [--shots <directory>]
//
// CHROMIUM names the browser to run, when Playwright's own is not installed.

const { values } = parseArgs({
  options: {
    reload: { type: 'boolean', default: false },
    restart: { type: 'boolean', default: false },
    narrow: { type: 'boolean', default: false },
    light: { type: 'boolean', default: false },
    shots: { type: 'string' },
  },
});

const gui = join(dirname(fileURLToPath(import.meta.url)), '..');
// Playwright comes with the MCP server the package already has.
const require = createRequire(
  createRequire(join(gui, 'package.json')).resolve('@playwright/mcp/package.json'),
);
const { chromium } = require('playwright-core');

const began = Date.now();
const log = (text: string) =>
  console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(5)}s ${text}`);
const failures: string[] = [];
function check(what: string, holds: boolean, got?: unknown): void {
  if (!holds) failures.push(got === undefined ? what : `${what}: ${JSON.stringify(got)}`);
  log(`${holds ? 'ok  ' : 'FAIL'} ${what}`);
}

const stack = spawn(process.execPath, ['dev/agent.ts', '--graph'], {
  cwd: gui,
  stdio: ['ignore', 'pipe', 'inherit'],
});
const { url, home } = await new Promise<{ url: string; home: string }>((done, fail) => {
  let url = '';
  stack.once('exit', (code) => fail(new Error(`the dev server exited (${code})`)));
  createInterface({ input: stack.stdout! }).on('line', (line) => {
    url = /^seeded: (\S+)/.exec(line)?.[1] ?? url;
    const home = /^home: (\S+)/.exec(line)?.[1];
    if (home) done({ url, home });
  });
});

const consoleErrors: string[] = [];
let browser;
try {
  browser = await chromium.launch(
    process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: 'chromium' },
  );
  const page = await browser.newPage({
    viewport: values.narrow ? { width: 900, height: 600 } : { width: 1440, height: 900 },
    colorScheme: values.light ? 'light' : 'dark',
  });
  page.on('console', (message: { type(): string; text(): string }) => {
    if (!['error', 'warning'].includes(message.type())) return;
    consoleErrors.push(message.text());
    log(`console: ${message.text()}`);
  });
  page.on('pageerror', (error: Error) => consoleErrors.push(error.message));
  // When each step's name first read as it does, to time a change to the graph.
  // An error no code caught reaches the window only.
  await page.addInitScript(`
    window.addEventListener('error', (event) => console.error(event.message));
    window.seen = [];
    const names = {};
    new MutationObserver(() => {
      for (const card of document.querySelectorAll('[data-step]')) {
        const name = card.getAttribute('aria-label');
        if (names[card.dataset.step] === name) continue;
        names[card.dataset.step] = name;
        window.seen.push([Date.now(), card.dataset.step, name]);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  `);
  await page.goto(url);
  await page.getByTestId('waiting-count').waitFor();

  const where = (): Promise<{
    name: string;
    ring: boolean;
    cut: string;
    seen: boolean;
    other: boolean;
  }> =>
    page.evaluate(`(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return { name: 'LOST' };
      const s = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      const top = document.elementFromPoint(
        Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1),
        Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1));
      const ring = e.matches(':focus-visible') && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
      // The outline against every box that would cut it.
      const out = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
      let cut = '';
      for (let box = e.parentElement; box && box !== document.documentElement; box = box.parentElement) {
        const style = getComputedStyle(box);
        if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
        const b = box.getBoundingClientRect();
        // What scrolls out of a long reading is not cut.
        const long = r.height > b.height;
        if (r.left - out < b.left - 1 || r.right + out > b.right + 1 ||
          (!long && (r.top - out < b.top - 1 || r.bottom + out > b.bottom + 1)))
          cut ||= (box.dataset.testid || box.className) + ' ' + [r.left - out - b.left, r.top - out - b.top, b.right - r.right - out, b.bottom - r.bottom - out].map(Math.round);
        if (style.position === 'fixed' || box.tagName === 'DIALOG') break;
      }
      return {
        // Marked otherwise: a text cursor, or the background of the selected row.
        other: e.matches('.cm-content') || e.closest('.options') !== null || e.closest('.free.active') !== null,
        cut: ring ? cut : '',
        name: e.tagName + ' ' + (e.dataset.testid || e.className) + ' "' + (e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 70) + '"',
        ring,
        seen: r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && !!top && (e.contains(top) || top.contains(e)),
      };
    })()`);
  const focusKept = async (after: string) => {
    const focus = await where();
    if (focus.name === 'LOST') check(`focus kept after ${after}`, false);
    else if (!focus.seen) check(`focus in view after ${after}`, false, focus.name);
    else if (!focus.ring && !focus.other) check(`focus outline after ${after}`, false, focus.name);
    else if (focus.cut) check(`focus outline whole after ${after}`, false, [focus.name, focus.cut]);
    return focus.name;
  };
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      await page.keyboard.press(key);
      await page.waitForTimeout(250);
      log(`${key.padEnd(12)} ${await focusKept(key)}`);
    }
  };
  const settle = () => page.waitForTimeout(900);
  const text = (testid: string): Promise<string> =>
    page.evaluate(`document.querySelector('[data-testid="${testid}"]')?.innerText ?? ''`);
  const states = (): Promise<string> =>
    page.evaluate(`[...document.querySelectorAll('[data-step]')]
      .map((e) => e.dataset.step + ' ' + e.querySelector('[data-testid=graph-state]').textContent.trim())
      .join(' | ')`);
  const waiting = async (): Promise<number> => Number((await text('waiting-count')) || 0);
  const rows = (): Promise<string[]> =>
    page.evaluate(`[...document.querySelectorAll('[data-testid=jobs] li[data-testid^=agent-]')]
      .map((e) => e.innerText.replaceAll(String.fromCharCode(10), ' '))`);
  const shot = async (name: string) => {
    if (values.shots) await page.screenshot({ path: join(values.shots, `${name}.png`) });
  };

  const counts: Record<string, number> = { plan: 1 };
  const delays: number[] = [];
  const act = async (actor: string, command: object, step?: string) => {
    const n = (counts[actor] = (counts[actor] ?? 0) + 1);
    const base = join(home, 'do', `${actor}.${n}`);
    writeFileSync(`${base}.json`, JSON.stringify(command));
    for (let i = 0; i < 150 && !existsSync(`${base}.out`); i++) await page.waitForTimeout(100);
    if (!existsSync(`${base}.out`)) throw new Error(`${actor} never ran its command ${n}`);
    const out = JSON.parse(readFileSync(`${base}.out`, 'utf8'));
    for (const reply of out.replies) {
      if (/"isError":true/.test(reply)) throw new Error(`${actor}: ${reply}`);
    }
    await settle();
    if (step) {
      const change = async () => {
        const seen = (await page.evaluate('window.seen')) as [number, string, string][];
        return seen.find(([time, id]) => id === step && time >= out.from)?.[0];
      };
      let at = await change();
      while (at === undefined && Date.now() - out.from < 3000) {
        await page.waitForTimeout(100);
        at = await change();
      }
      const delay = at === undefined ? Infinity : at - out.from;
      delays.push(delay);
      check(`${step} follows ${actor} within 3 s`, delay <= 3000, String(delay));
    }
    log(`[${actor}] ${await states()}`);
    await focusKept(`${actor} acted`);
  };
  const started = () =>
    readFileSync(join(home, 'do', 'started.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { actor: string; agent: string; model?: string });
  const name = (actor: string) => started().findLast((one) => one.actor === actor)!.agent;

  // The job's line in the jobs panel, through the palette.
  const openGraph = async () => {
    await press('Control+k');
    await page.keyboard.type('Cart job');
    await page.waitForTimeout(400);
    await press('Enter', 'ArrowUp', 'ArrowUp', 'Enter');
    await settle();
    check('the graph opens with the focus on a step', (await where()).name.includes('step '));
    await twoRows();
  };
  const twoRows = async () => {
    const shown = (await page.evaluate(`(() => {
      const box = document.querySelector('[data-testid=plan-graph]').parentElement.getBoundingClientRect();
      return new Set([...document.querySelectorAll('[data-step]')]
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.top >= box.top - 1 && r.bottom <= box.bottom + 1)
        .map((r) => Math.round(r.top))).size;
    })()`)) as number;
    check('the graph shows two rows of cards', shown >= 2, shown);
  };
  // From the graph to a step's agent window.
  const openAgent = async (step: string, agent: string) => {
    await card(step);
    await press('Enter');
    await settle();
    check(
      `Enter opens the agent of ${step}`,
      (await text('modal-title')).includes(`Agent ${agent}`),
      await text('modal-title'),
    );
  };
  const backToStep = async (title: string) => {
    await press('Escape');
    await settle();
    const focus = (await where()).name;
    check(
      `Escape goes back to ${title} in the graph`,
      focus.includes(' step ') && focus.includes(`"${title},`),
      focus,
    );
  };
  const card = async (step: string) => {
    for (const key of [
      'ArrowLeft',
      'ArrowLeft',
      'ArrowLeft',
      'ArrowUp',
      'ArrowDown',
      'ArrowRight',
    ]) {
      const at = await page.evaluate('document.activeElement.dataset.step');
      if (at === step) return;
      await press(key);
    }
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight']) {
      if ((await page.evaluate('document.activeElement.dataset.step')) === step) return;
      await press(key);
    }
    check(
      `arrows reach ${step}`,
      false,
      await page.evaluate('document.activeElement.dataset.step'),
    );
  };
  const tabTo = async (testid: string, key = 'Tab') => {
    for (let i = 0; i < 30; i++) {
      if ((await page.evaluate('document.activeElement.dataset.testid')) === testid) return;
      await press(key);
    }
    check(`${key} reaches ${testid}`, false);
  };
  // Opens the next waiting item and gives back what it says.
  const nextItem = async (): Promise<string> => {
    await press('Alt+n');
    await settle();
    return (await text('item-dock')).replaceAll('\n', ' ');
  };
  const choose = async (step: string, label: RegExp) => {
    await card(step);
    await press('Enter');
    const focus = (await where()).name;
    check(`${step} offers ${label}`, label.test(focus), focus);
    await press('Enter');
    await settle();
    await focusKept(`the choice of ${step}`);
  };
  const detail = () => text('graph-detail');

  log('## approve, with one model changed in the graph');
  check('Alt+N opens the approval', /Approve the 5 steps/.test(await nextItem()));
  await press('Control+o');
  await settle();
  check('Ctrl+O opens the graph on its first step', /Cart store/.test((await where()).name));
  await press('t');
  const before = (await text('plan-text')).split('\n');
  await press('t', 'Enter', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'Enter');
  await settle();
  check(
    'the card shows the chosen model',
    /scripted-large/.test((await where()).name) || /scripted-large/.test(await detail()),
  );
  await press('Escape');
  check('Escape goes back to the step', /step .*Cart store/.test((await where()).name));
  await press('t');
  const after = (await text('plan-text')).split('\n');
  const added = after.filter((line) => !before.includes(line));
  check(
    'one line of the plan changed',
    after.length === before.length + 1 &&
      added.length === 1 &&
      before.every((line) => after.includes(line)),
    added,
  );
  await press('t', 'Escape');
  check(
    'your own change leaves the approval item as it is',
    !(await text('item-dock')).includes('That item changed'),
    await text('item-dock'),
  );
  check('Alt+N shows it again', /Approve the 5 steps/.test(await nextItem()));
  await press('Enter');
  await settle();
  await settle();
  check('nothing waits once approved', (await waiting()) === 0, await waiting());

  log('## follow the steps');
  await openGraph();
  check(
    'the edit note leaves with the approval',
    (await page.getByTestId('plan-edited').count()) === 0,
  );
  await shot('1-running');
  await act(
    's2',
    {
      done: {
        questions: [
          {
            text: 'Which path for the cart page?',
            recommendation: '/cart',
            alternatives: ['/basket'],
          },
        ],
      },
    },
    's2',
  );
  check("the orchestrator's question does not count", (await waiting()) === 0, await waiting());
  await act('s1', { write: 'store.ts', done: {} }, 's1');
  await act(
    'r1',
    {
      done: {
        findings: [{ severity: 'blocking', text: 'Carts are never deleted', route: 'send back' }],
      },
    },
    'r1',
  );
  const decide = {
    tool: 'review_decide',
    args: { name: name('r1'), decisions: [{ n: 1, decision: 'sent' }] },
  };
  await act('lead', { calls: [decide] }, 's1');
  check(
    's1 reads as sent back',
    /s1 . sent back . round 1 of 2/.test(await states()),
    await states(),
  );
  await act('s1', { write: 'purge.ts', done: {} }, 's1');
  await act(
    'lead',
    {
      calls: [{ tool: 'agent_modify', args: { name: name('r1'), text: 'Check the store again' } }],
    },
    'r1',
  );
  await act('r1', { done: {} }, 'r1');
  await act('lead', { calls: [{ tool: 'agent_drop', args: { name: name('r1') } }] }, 'r1');
  check(
    'the model started is the one chosen',
    started().find((one) => one.actor === 's1')!.model === 'scripted-large',
  );
  check(
    'the other step started on the default',
    started().find((one) => one.actor === 's2')!.model === undefined,
  );
  check('one item waits on you', (await waiting()) === 1, await waiting());
  const waits = await page.evaluate(`document.querySelector('[data-testid=waiting]').innerText`);
  check(
    'it is the apply of s1, not the question',
    /cart-store/.test(String(waits)) && !/cart-page/.test(String(waits)),
    waits,
  );
  const listed = await rows();
  check(
    'the question says who has it',
    listed.some((row) => /cart-page . orchestrator/.test(row)),
    listed,
  );
  const colors = await page.evaluate(`Object.fromEntries(['cart-page', 'cart-store'].map((n) => {
    const row = document.querySelector('[data-testid="agent-' + n + '"] button');
    return [n, [...row.querySelectorAll('span')].map((s) => s.textContent.trim() + '=' + getComputedStyle(s).color).filter((s) => /orchestrator|apply|cart/.test(s))];
  }))`);
  const grey = (await page.evaluate(`(() => {
    const color = (name) => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(' + name + ')';
      const found = getComputedStyle(probe).color;
      probe.remove();
      return found;
    };
    return { muted: color('--muted'), accent: color('--accent') };
  })()`)) as { muted: string; accent: string };
  const spans = colors as Record<string, string[]>;
  const colorOf = (row: string, part: RegExp) =>
    spans[row]!.find((span) => part.test(span.split('=')[0]!))?.split('=')[1];
  check(
    'the row left to the orchestrator is grey',
    colorOf('cart-page', /orchestrator/) === grey.muted &&
      colorOf('cart-page', /^cart-page$/) === grey.muted &&
      colorOf('cart-store', /^cart-store$/) !== grey.muted &&
      colorOf('cart-store', /^apply$/) === grey.accent,
    { colors, grey },
  );
  await shot('2-one-each');
  const tree = await page.locator('[data-testid=plan-graph]').ariaSnapshot();
  log(tree);
  for (const [sort, name] of [
    ['a state', /button "Cart page, implement, .*, → orchestrator, cart-page asks"/],
    ['what it follows', /button "Expiry banner, .*[,.] follows Store review and Cart page"/],
    ['what it loops back to', /button "Store review, .*, loops back to Cart store, 1 round"/],
    [
      'a wait, once',
      /button "Expiry banner, (?![^"]*waits for[^"]*waits for)[^"]*Waits for Cart store[^"]*"/,
    ],
    [
      'a wait it repeats',
      /button "Cart check, [^"]*waits for Expiry banner, follows Expiry banner"/,
    ],
  ] as const) {
    check(`a screen reader name says ${sort}`, name.test(tree));
  }
  const tip = await page.getAttribute('[data-step="s2"]', 'title');
  check(
    "a card's tooltip holds its state and reason",
    tip === '→ orchestrator · cart-page asks',
    tip,
  );

  log('## open the agent of a step');
  await openAgent('s2', 'cart-page');
  check(
    'the question is offered, said as left to the orchestrator',
    (await text('agent-actions')) === 'Actions · left to the orchestrator',
    await text('agent-actions'),
  );
  await press('Tab', 'Shift+Tab');
  await backToStep('Cart page');
  await press('Escape');
  check(
    'closing the graph keeps the focus',
    /job-progress/.test((await where()).name),
    (await where()).name,
  );

  if (values.reload) {
    log('## reload');
    await page.reload();
    await page.getByTestId('waiting-count').waitFor();
    await settle();
    log(`after reload: ${(await where()).name}`);
    await openGraph();
  }
  if (values.restart) {
    log('## server restart, the graph open');
    await openGraph();
    await card('s2');
    stack.kill('SIGUSR2');
    await page.waitForTimeout(6000);
    log(`after restart: ${await states()}`);
    log(`graph says: ${await text('plan-news')}`);
    check(
      'the focus stays on the step through the restart',
      /step .*Cart page/.test((await where()).name),
      (await where()).name,
    );
    await shot('restart');
    await press('Escape');
    await tabTo('resume-all', 'ArrowUp');
    await press('Enter');
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(500);
      await focusKept('Resume');
    }
    log(`resumed: ${(await rows()).join(' ; ')} | ${await text('stopped')}`);
    await openGraph();
    log(`graph after resume: ${await states()}`);
  }

  log('## answer the question');
  // A reload or a restart leaves the graph open.
  if (await page.getByTestId('modal').count()) await press('Escape');
  await openGraph();
  await act(
    'lead',
    {
      calls: [
        {
          tool: 'agent_update',
          args: { name: name('s2'), pass_up: 'Only you can choose the path' },
        },
      ],
    },
    's2',
  );
  check('two items wait on you once passed up', (await waiting()) === 2, await waiting());
  await openAgent('s2', 'cart-page');
  await tabTo('agent-actions');
  await press('Enter');
  await settle();
  let item = await text('item-dock');
  check('the window opens the question', /Which path/.test(item), item.slice(0, 200));
  await press('2', 'Enter');
  await settle();
  const heard = readFileSync(join(home, 'do', 'said.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { actor: string; said: string })
    .filter((one) => one.actor === 's2')
    .map((one) => one.said);
  check(
    'the agent receives the answer',
    heard.slice(1).some((said) => said.includes('/basket')),
    heard,
  );
  await act('s2', { write: 'page.ts', done: {} });

  log('## apply and commit');
  const waitingList = () =>
    page.evaluate(
      `document.querySelector('[data-testid=waiting]')?.innerText ?? ''`,
    ) as Promise<string>;
  // Each apply and commit item in turn; `leave` names an agent whose commit is left to the end.
  const applyAll = async (leave?: string) => {
    for (let i = 0; i < 6 && /apply|commit/i.test(await waitingList()); i++) {
      item = await nextItem();
      log(`item: ${item.slice(0, 90)}`);
      if (leave && item.includes(`${leave} waits for its commit`)) {
        await press('Escape');
        return;
      }
      check(
        'the item is an apply or a commit',
        /ready to apply|waits for its commit/.test(item),
        item.slice(0, 120),
      );
      await press('Enter');
      await page.waitForTimeout(2500);
      await focusKept('an apply');
    }
  };
  await openGraph();
  await openAgent('s1', 'cart-store');
  await tabTo('agent-actions');
  await press('Enter');
  await settle();
  item = await text('item-dock');
  check('the window opens the apply', /ready to apply/.test(item), item.slice(0, 200));
  await press('Enter');
  await page.waitForTimeout(2500);
  await focusKept('an apply');
  await applyAll();
  await openGraph();
  check(
    's1 and s2 read as applied',
    /s1 . applied .*s2 . applied/.test(await states()),
    await states(),
  );
  await shot('3-applied');

  log('## wave 2');
  await choose('s3', /Start/);
  await act('s3', { write: 'banner.ts', done: {} }, 's3');
  await press('Escape');
  await applyAll('expiry-banner');
  await openGraph();

  log('## wave 3, the check');
  await choose('v1', /Start/);
  await card('v1');
  await press('Enter');
  await settle();
  check(
    "Enter opens the check's agent",
    /Agent cart-check/.test(await text('modal-title')),
    await text('modal-title'),
  );
  await shot('4-check');
  await act('v1', { done: {} });
  await settle();
  await focusKept('the agent ended under its window');
  await backToStep('Cart check');
  await press('Escape');
  await openGraph();
  check(
    'every step has run, and only the commit left out waits',
    !/waits for|work|hand|ready/.test(await states()) &&
      /s3 . applied . waits on you/.test(await states()),
    await states(),
  );

  log('## done and commit');
  await tabTo('job-done', 'Shift+Tab');
  await shot('5-before-done');
  await press('Enter');
  await page.keyboard.type('Carts expire now.');
  await press('Control+Enter');
  await settle();
  check(
    'Done asks whether to commit',
    (await page.getByTestId('job-done-ask').count()) === 1,
    await text('job-done-dialog'),
  );
  if (await page.getByTestId('job-done-ask').count()) {
    log(`asked: ${await text('job-done-ask')}`);
    await shot('6-ask');
    await tabTo('job-done-commit-true');
    await press('Enter');
  }
  await page.waitForTimeout(5000);
  log(`after the end: ${await focusKept('the end of the job')}`);
  await shot('7-done');
  log(await text('modal'));
  log(await text('jobs'));
  for (const repo of ['shop-api', 'shop-web']) {
    const git = (...args: string[]) =>
      String(execFileSync('git', ['-C', join(home, 'repos', repo), ...args])).trim();
    const commits = git('log', '--format=%s').split('\n');
    log(
      `${repo}: ${JSON.stringify(commits)}, left: ${JSON.stringify(git('status', '--porcelain'))}`,
    );
    check(
      `${repo} is committed`,
      commits.length > 1 && git('status', '--porcelain') === '',
      commits,
    );
  }
  check('every timed change was read', delays.length >= 5, delays);
  log(`server change to graph, ms: ${JSON.stringify(delays)}`);
  check('no console error', consoleErrors.length === 0, consoleErrors);
} catch (error) {
  failures.push((error as Error).message);
  console.error(error);
} finally {
  await browser?.close();
  stack.kill('SIGTERM');
}
console.log(failures.length ? `\nFAILED\n${failures.join('\n')}` : '\nPASSED');
process.exitCode = failures.length ? 1 : 0;
