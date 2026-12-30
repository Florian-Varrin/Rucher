import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { type AddressInfo, createServer as createProbe } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createWorkspace, openCarnetStore, registerInterface } from '@rucher/core';
import { claudeCode } from '@rucher/harness-claude-code';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '@rucher/server';
import {
  scriptedHarness,
  scriptedHistory,
  type Stage,
  type Step,
  type TranscriptEntry,
  type Transcripts,
} from './harness.ts';
import { startRelay } from './relay.ts';

// How smooth the production build stays while a reply streams, in headless Chromium: the time
// between frames, from a key press to the frame after it, and from the last piece sent to it shown.
// The switch cases time Ctrl+Tab between three open workspaces, to the frame after the key.
// Starts its own server, relay and browser on a throwaway home, and stops them.
//
//   node dev/measure.ts [--runs 3] [--cases long,slow,reply,reply-slow,agents,busy]
//   node dev/measure.ts --cases switch-50,switch-300,switch-900,switch-900-slow
//
// To compare builds, give each as `--dist name=folder` with the `--port` they were built for
// (`VITE_RUCHER_WS=ws://127.0.0.1:<port>`): their runs alternate, so that both see the same machine.
//
// The packages the GUI depends on must be built. CHROMIUM names the browser to run, when
// Playwright's own is not installed.

const PIECE = 16;
const PIECE_MS = 20;
const KEY_MS = 150;
const SWITCHES = 12;
const SWITCHED = ['shop', 'depot', 'till'];
const END = 'END-OF-REPLY';

interface Case {
  rounds: number;
  chars: number;
  agents?: number;
  // How many times slower the page's processor is.
  throttle?: number;
  sessions?: number;
  listed?: number;
  switching?: boolean;
}

// A round is three rows: the message, the work and the answer.
const CASES: Record<string, Case> = {
  long: { rounds: 200, chars: 8000 },
  slow: { rounds: 200, chars: 8000, throttle: 4 },
  reply: { rounds: 2, chars: 40_000 },
  'reply-slow': { rounds: 2, chars: 40_000, throttle: 4 },
  agents: { rounds: 200, chars: 8000, agents: 3 },
  busy: { rounds: 200, chars: 8000, agents: 3, sessions: 100, listed: 40 },
  'switch-50': { rounds: 17, chars: 0, switching: true },
  'switch-300': { rounds: 100, chars: 0, switching: true },
  'switch-900': { rounds: 300, chars: 0, switching: true },
  'switch-50-slow': { rounds: 17, chars: 0, switching: true, throttle: 4 },
  'switch-300-slow': { rounds: 100, chars: 0, switching: true, throttle: 4 },
  'switch-900-slow': { rounds: 300, chars: 0, switching: true, throttle: 4 },
};

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '3' },
    cases: { type: 'string', default: Object.keys(CASES).join(',') },
    dist: { type: 'string', multiple: true },
    port: { type: 'string' },
  },
});

const gui = join(dirname(fileURLToPath(import.meta.url)), '..');

function markdown(chars: number): string {
  const parts: string[] = [];
  let length = 0;
  for (let index = 1; length < chars; index++) {
    const part = [
      `## Step ${index}`,
      `The **cache** reads through \`src/cache.ts\`, and *every* write drops its key, so that a reader never sees an older price. See [the design](https://example.com/${index}).`,
      `- the route and its query make the key\n- a miss asks the database\n  - then stores the row\n- an error skips the cache`,
      '```ts\nexport async function read(key: string) {\n  return (await cache.get(key)) ?? load(key);\n}\n```',
      `| Case | Cost |\n| --- | --- |\n| hit | 1 ms |\n| miss | ${index} ms |`,
    ][index % 5]!;
    parts.push(part);
    length += part.length + 2;
  }
  return `${parts.join('\n\n').slice(0, chars)}\n\n${END}`;
}

function history(rounds: number): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  const start = Date.now() - 3_600_000;
  // Two threads sharing ids would have their rows patched instead of replaced.
  const thread = randomUUID().slice(0, 8);
  for (let round = 0; round < rounds; round++) {
    const at = (step: number) => new Date(start + round * 1000 + step).toISOString();
    entries.push(
      {
        id: `u${thread}-${round}`,
        at: at(0),
        role: 'user',
        text: `Check the price of item ${round}.`,
      },
      {
        id: `t${thread}-${round}`,
        at: at(1),
        role: 'assistant',
        text: '',
        reasoning: 'The price is read through the cache.',
        reasoningMs: 2000,
        tools: ['Read', 'Grep', 'Bash'].map((name, index) => ({
          id: `call-${thread}-${round}-${index}`,
          name,
          line: `${name} src/cache-${round}.ts`,
          category: 'read',
          raw: { file_path: `src/cache-${round}.ts` },
          status: 'done',
        })),
      },
      {
        id: `a${thread}-${round}`,
        at: at(2),
        role: 'assistant',
        text: `Item ${round} is read from **\`cache\`** first.\n\n- the key holds the route\n- it lives 300 seconds`,
      },
    );
  }
  return entries;
}

// When the last piece of the main's reply was sent.
let sentAt = 0;
let startAgents = () => {};
let agentsMayWrite = new Promise<void>((resolve) => (startAgents = resolve));

function streamed(stage: Stage, chars: number): Step[] {
  const id = randomUUID();
  const text = markdown(chars);
  const pieces: Step[] = [];
  for (let from = 0; from < text.length; from += PIECE) {
    pieces.push({
      wait: PIECE_MS,
      event: { type: 'delta', messageId: id, text: text.slice(from, from + PIECE) },
    });
  }
  if (stage.agent === undefined) pieces.push({ wait: 0, run: () => void (sentAt = Date.now()) });
  const end = stage
    .reply(id, text, 100_000, 400_000)
    .filter((step) => !('event' in step) || step.event.type !== 'delta');
  return [...pieces, ...end];
}

function script(said: string, stage: Stage): Step[] | undefined {
  const seeded = /^seed (\d+)$/.exec(said);
  if (seeded) {
    stage.transcript.unshift(...history(Number(seeded[1])));
    return stage.reply(randomUUID(), 'Ready.', 100_000, 400_000);
  }
  const agent = /write-along (\d+)/.exec(said);
  if (agent) {
    return [{ wait: 0, run: () => agentsMayWrite }, ...streamed(stage, Number(agent[1]))];
  }
  const main = /^stream (\d+)$/.exec(said);
  if (main) return streamed(stage, Number(main[1]));
  return undefined;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createProbe();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
};

async function serve(dist: string) {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    try {
      const file = path === '/' ? 'index.html' : path.slice(1);
      const body = readFileSync(join(dist, file));
      response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve('@playwright/mcp/package.json'))(
  'playwright-core',
) as { chromium: { launch(options: object): Promise<Browser> } };

interface Page {
  goto(url: string): Promise<unknown>;
  evaluate<T>(run: string): Promise<T>;
  waitForFunction(run: string, arg?: unknown, options?: object): Promise<unknown>;
  click(selector: string): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
}
interface Browser {
  newContext(options: object): Promise<{
    addInitScript(script: string): Promise<void>;
    newPage(): Promise<Page>;
    newCDPSession(page: Page): Promise<{ send(method: string, params: object): Promise<unknown> }>;
  }>;
  close(): Promise<void>;
}

const THREAD = `document.querySelector('[data-testid="thread"]')`;

const WATCH = `(() => {
  const m = (window.measure = { frames: [], keys: [], tabs: [], on: false, shownAt: 0 });
  let last = performance.now();
  const frame = (now) => {
    if (m.on) m.frames.push(now - last);
    last = now;
    if (m.on && !m.shownAt) {
      const replies = ${THREAD}.querySelectorAll(':scope > .row.message');
      if (replies[replies.length - 1]?.textContent.includes('${END}')) m.shownAt = Date.now();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  addEventListener('keydown', (event) => {
    if (!m.on) return;
    const into = event.key === 'Tab' ? m.tabs : m.keys;
    requestAnimationFrame(() => setTimeout(() => into.push(performance.now() - event.timeStamp)));
  }, true);
})()`;

// What is running or left on disk, the last started first to go.
const running: (() => unknown)[] = [];
let stopping = Promise.resolve();

// One after the other, so that an interrupt and an ending run do not stop things out of order.
function stopDownTo(left: number): Promise<void> {
  stopping = stopping.then(async () => {
    while (running.length > left) {
      try {
        await running.pop()!();
      } catch (error) {
        console.error(error);
      }
    }
  });
  return stopping;
}

let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = true;
    void stopDownTo(0).then(() => process.exit(signal === 'SIGINT' ? 130 : 143));
  });
}

interface Sample {
  frames: number[];
  keys: number[];
  lag: number;
  seconds: number;
  rows: number;
  fromBottom: number;
}

// A server on a throwaway home with those workspaces, the relay in front of it and a client.
async function stand(relayPort: number, names: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-measure-'));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  running.push(() => rmSync(root, { recursive: true, force: true }));
  const workspaces = names.map((name) => {
    const repo = join(root, name);
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', repo]);
    return createWorkspace(name, { repos: [repo], env });
  });
  const transcripts: Transcripts = new Map();
  agentsMayWrite = new Promise<void>((resolve) => (startAgents = resolve));
  const server = await startServer({
    env,
    version: '0.0.0-dev',
    harness: () => scriptedHarness({ transcripts, stepMs: PIECE_MS, script }),
    history: scriptedHistory(transcripts),
    idleMinutes: 0,
  });
  running.push(() => server.stop());
  const relay = await startRelay(server.socketPath, relayPort);
  running.push(async () => {
    for (const ws of relay.wss.clients) ws.terminate();
    relay.wss.close();
    // Its sockets to the server close a moment later, and the server logs it.
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'gui-measure' },
  });
  running.push(
    () =>
      new Promise<void>((resolve) => {
        client.onClose(() => resolve());
        client.close();
      }),
  );

  const seeded = async (workspace: string, name: string, rounds: number) => {
    const { session } = await client.request('session.create', {
      workspace,
      name,
      kind: 'active',
    });
    const say = (text: string) =>
      client.request('chat.send', { session: session.id, target: { to: 'main' }, text });
    await say(`seed ${rounds}`);
    for (let attempt = 0; attempt < 600; attempt++) {
      const { sessions } = await client.request('session.list', {});
      if (sessions.find((each) => each.id === session.id)?.activity !== 'running') {
        return { id: session.id, say };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('the session did not settle');
  };
  return { env, client, workspaces, seeded };
}

// Every earlier entry, then back to the end.
async function loadAll(page: Page): Promise<void> {
  await page.waitForFunction(`${THREAD}?.querySelector('.row') !== null`);
  await page.waitForFunction(
    `(() => {
      const thread = ${THREAD};
      if (!thread.querySelector('[data-testid="thread-spacer"]')) return true;
      thread.scrollTop = 0;
      return false;
    })()`,
    undefined,
    { polling: 100, timeout: 120_000 },
  );
  await page.evaluate(`${THREAD}.scrollTop = ${THREAD}.scrollHeight`);
}

async function switching(browser: Browser, url: string, relayPort: number, wanted: Case) {
  const before = running.length;
  try {
    const { seeded } = await stand(relayPort, SWITCHED);
    const selected: Record<string, { session: string }> = {};
    for (const name of SWITCHED) {
      selected[name] = { session: (await seeded(name, `${name}-thread`, wanted.rounds)).id };
    }
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const saved = JSON.stringify({ open: SWITCHED, active: SWITCHED[0], selected });
    await context.addInitScript(
      `localStorage.setItem('rucher.gui.workspaces', ${JSON.stringify(saved)})`,
    );
    const page = await context.newPage();
    await page.goto(url);
    let at = 0;
    const shown = (name: string) =>
      page.waitForFunction(`${THREAD}?.getAttribute('aria-label') === 'Thread of ${name}-thread'`);
    for (const name of SWITCHED) {
      if (at++ > 0) await page.keyboard.press('Control+Tab');
      await shown(name);
      await loadAll(page);
    }
    await page.evaluate(WATCH);
    const throttle = await context.newCDPSession(page);
    await throttle.send('Emulation.setCPUThrottlingRate', { rate: wanted.throttle ?? 1 });
    await page.evaluate('window.measure.on = true');
    const rows: number[] = [];
    for (let turn = 0; turn < SWITCHES; turn++) {
      await page.keyboard.press('Control+Tab');
      await shown(SWITCHED[turn % SWITCHED.length]!);
      await new Promise((resolve) => setTimeout(resolve, 200 * (wanted.throttle ?? 1) + 300));
      rows.push(await page.evaluate(`${THREAD}.querySelectorAll(':scope > .row').length`));
    }
    const taken = await page.evaluate<number[]>('window.measure.tabs');
    await throttle.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    return { taken, rows: Math.max(...rows) };
  } finally {
    await stopDownTo(before);
  }
}

async function measure(
  browser: Browser,
  url: string,
  relayPort: number,
  wanted: Case,
): Promise<Sample> {
  const before = running.length;
  try {
    const { env, client, workspaces, seeded } = await stand(relayPort, ['shop']);
    const workspace = workspaces[0]!;

    if (wanted.sessions) {
      const store = openCarnetStore({ env });
      try {
        const carnet = store.workspace(workspace.name);
        const ids = Array.from({ length: wanted.sessions }, (_, index) => {
          const id = randomUUID();
          carnet.sessions.ensure(id, workspace.runDirectory);
          carnet.sessions.name(id, `session-${index}`);
          return id;
        });
        for (let index = 0; index < (wanted.listed ?? 0); index++) {
          const session = ids[index % 10]!;
          const name = `worker-${index}`;
          carnet.agents.start(session, { name, task: `Task ${index}`, kind: 'implement' });
          carnet.agents.update(session, name, { status: 'running', note: 'writing the handler' });
        }
      } finally {
        store.close();
      }
    }

    const { id, say } = await seeded(workspace.name, 'measured', wanted.rounds);

    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    await page.goto(url);
    await page.click('[data-testid="tree"] :text-is("measured")');
    await loadAll(page);

    for (let index = 0; index < (wanted.agents ?? 0); index++) {
      await client.request('agent.create', {
        session: id,
        name: `writer-${index}`,
        task: 'Write along',
        kind: 'research',
        mode: 'cold',
        mission: `write-along ${wanted.chars}`,
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await page.click('[data-testid="composer-form"] .cm-content');
    await page.evaluate(WATCH);
    const throttle = await context.newCDPSession(page);
    await throttle.send('Emulation.setCPUThrottlingRate', { rate: wanted.throttle ?? 1 });

    sentAt = 0;
    const started = Date.now();
    await page.evaluate('window.measure.on = true');
    startAgents();
    await say(`stream ${wanted.chars}`);
    let typing = true;
    const typed = (async () => {
      while (typing) {
        await page.keyboard.press('a');
        await new Promise((resolve) => setTimeout(resolve, KEY_MS));
      }
    })();
    try {
      await page.waitForFunction('window.measure.shownAt > 0', undefined, {
        polling: 100,
        timeout: 600_000,
      });
    } finally {
      typing = false;
      await typed;
    }
    const result = await page.evaluate<Omit<Sample, 'lag' | 'seconds'> & { shownAt: number }>(
      `(() => {
        const m = window.measure;
        m.on = false;
        const thread = ${THREAD};
        return {
          frames: m.frames,
          keys: m.keys,
          shownAt: m.shownAt,
          rows: thread.querySelectorAll(':scope > .row').length,
          fromBottom: thread.scrollHeight - thread.scrollTop - thread.clientHeight,
        };
      })()`,
    );
    await throttle.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    return { ...result, lag: result.shownAt - sentAt, seconds: (sentAt - started) / 1000 };
  } finally {
    await stopDownTo(before);
  }
}

const quantile = (all: number[], at: number) =>
  all.toSorted((a, b) => a - b)[Math.min(all.length - 1, Math.floor(all.length * at))] ?? 0;

// The middle of the runs, and how far apart they are.
function middle(all: number[]): string {
  const sorted = all.toSorted((a, b) => a - b);
  const round = (value: number) => Math.round(value);
  return `${round(quantile(all, 0.5))} (${round(sorted[0]!)}–${round(sorted.at(-1)!)})`;
}

const work = mkdtempSync(join(tmpdir(), 'rucher-measure-build-'));
running.push(() => rmSync(work, { recursive: true, force: true }));
try {
  registerInterface(claudeCode);
  if (values.dist && !values.port) throw new Error('--dist needs the --port it was built for');
  const relayPort = values.port ? Number(values.port) : await freePort();
  if (!values.dist) {
    execFileSync(
      join(gui, 'node_modules', '.bin', 'vp'),
      ['build', '--outDir', work, '--emptyOutDir'],
      {
        cwd: gui,
        env: { ...process.env, VITE_RUCHER_WS: `ws://127.0.0.1:${relayPort}` },
        stdio: ['ignore', 'ignore', 'inherit'],
      },
    );
  }
  const builds: { label: string; url: string }[] = [];
  for (const given of values.dist ?? [`=${work}`]) {
    const [label = '', dist = ''] = given.split('=');
    const served = await serve(resolve(dist));
    running.push(() => {
      served.server.close();
      served.server.closeAllConnections();
    });
    builds.push({ label, url: served.url });
  }
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
    // Playwright would exit before the rest is stopped.
    handleSIGINT: false,
    handleSIGTERM: false,
  });
  running.push(() => browser.close());
  const table = [
    '| Case | rows | frame median | frame p95 | frame max | key median | key p95 | late at end | stream |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const switched = [
    '| Case | rows drawn | switch median | switch max |',
    '| --- | --- | --- | --- |',
  ];
  for (const name of values.cases.split(',')) {
    const wanted = CASES[name];
    if (!wanted) throw new Error(`unknown case: ${name}`);
    if (wanted.switching) {
      const taken = builds.map((build) => ({ ...build, times: [] as number[][], rows: 0 }));
      for (let run = 0; run < Number(values.runs); run++) {
        for (const each of taken) {
          const sample = await switching(browser, each.url, relayPort, wanted);
          each.times.push(sample.taken);
          each.rows = sample.rows;
          console.error(
            `${name} ${each.label} #${run + 1}: ${sample.taken.map(Math.round).join(' ')}`,
          );
        }
      }
      for (const { label, times, rows } of taken) {
        switched.push(
          `| ${`${name} ${label}`.trim()} | ${rows} | ${middle(times.map((each) => quantile(each, 0.5)))} | ${middle(times.map((each) => Math.max(...each)))} |`,
        );
      }
      continue;
    }
    const taken = builds.map((build) => ({ ...build, samples: [] as Sample[] }));
    for (let run = 0; run < Number(values.runs); run++) {
      for (const { label, url, samples } of taken) {
        const sample = await measure(browser, url, relayPort, wanted);
        samples.push(sample);
        console.error(
          `${name} ${label} #${run + 1}: ${sample.rows} rows, frame p50 ${quantile(sample.frames, 0.5).toFixed(0)} p95 ${quantile(sample.frames, 0.95).toFixed(0)}, key p95 ${quantile(sample.keys, 0.95).toFixed(0)}, late ${sample.lag} ms, ${sample.fromBottom} px from the bottom`,
        );
      }
    }
    for (const { label, samples } of taken) {
      const of = (pick: (sample: Sample) => number) => middle(samples.map(pick));
      table.push(
        `| ${`${name} ${label}`.trim()} | ${samples[0]!.rows} | ${of((s) => quantile(s.frames, 0.5))} | ${of((s) => quantile(s.frames, 0.95))} | ${of((s) => Math.max(...s.frames))} | ${of((s) => quantile(s.keys, 0.5))} | ${of((s) => quantile(s.keys, 0.95))} | ${of((s) => s.lag)} | ${samples.map((s) => Math.round(s.seconds)).join('/')} s |`,
      );
    }
  }
  console.log(`Milliseconds: the middle of ${values.runs} runs (lowest–highest).\n`);
  if (table.length > 2) console.log(table.join('\n'));
  if (switched.length > 2) console.log(switched.join('\n'));
} finally {
  await stopDownTo(0);
}
