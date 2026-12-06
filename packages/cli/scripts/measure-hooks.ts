// What each hook injects into the model, in bytes and estimated tokens, on a throwaway home:
// once on a fresh session, once on a session holding agents, notes and references.
// Runs the built CLI: pnpm run build first.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWorkspace, openCarnet, rulesVersion } from '@rucher/carnet';

const CLI = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
const SESSION = '0360889d-99c7-4c8f-8447-50ce30696e5a';

const root = mkdtempSync(join(tmpdir(), 'rucher-measure-'));
const api = join(root, 'api');
mkdirSync(join(api, 'src'), { recursive: true });
writeFileSync(join(api, 'src', 'cache.ts'), 'export const ttl = 300;\n');

// The measure must never read or write the caller's own Rucher or Claude state.
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith('RUCHER_') && key !== 'CLAUDE_CONFIG_DIR',
  ),
);
const home = { RUCHER_HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: join(root, 'claude') };
const workspace = createWorkspace('shop', { env: home, repos: [api] });
const env = {
  ...inherited,
  ...home,
  RUCHER_HOOK_DEBUG: '1',
  RUCHER_SESSION_ID: SESSION,
  RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
};
const debugLog = join(home.RUCHER_HOME, 'state', 'hook-debug.jsonl');

interface Measure {
  state: string;
  hook: string;
  bytes: number;
  tokens: number;
}

const measures: Measure[] = [];

function logged(): { bytes: number; tokens: number }[] {
  try {
    return readFileSync(debugLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { bytes: number; tokens: number });
  } catch {
    return [];
  }
}

function run(state: string, label: string, hook: string, payload: object): void {
  const before = logged().length;
  const result = spawnSync(process.execPath, [CLI, 'hook', hook], {
    input: JSON.stringify({ session_id: SESSION, cwd: workspace.runDirectory, ...payload }),
    env,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`${hook} failed: ${result.stderr}`);
  const entry = logged()[before];
  if (!entry) throw new Error(`${hook} logged nothing`);
  measures.push({ state, hook: label, bytes: entry.bytes, tokens: entry.tokens });
}

function measureAll(state: string): void {
  for (const source of ['startup', 'compact', 'clear', 'resume']) {
    run(state, `SessionStart ${source}`, 'session-start', { source });
  }
  run(state, 'UserPromptSubmit', 'user-prompt-submit', { prompt: 'go on' });
  run(state, 'PostToolUse, nothing changed', 'post-tool-use', {
    tool_name: 'Read',
    tool_input: { file_path: join(api, 'src', 'cache.ts') },
  });
}

function populate(): void {
  const carnet = openCarnet({ env: home, workspace: 'shop' });
  try {
    carnet.table.set(SESSION, { text: 'Waiting on cache-check findings', status: 'review' });
    for (let i = 1; i <= 40; i += 1) {
      carnet.notes.add({
        kind: ['learning', 'decision', 'dead_end'][i % 3]!,
        text: `Note ${i}: the catalog cache refills on product update and keeps a TTL per route, so a stale price lasts at most one minute`,
        repos: i % 2 ? ['api'] : [],
        session: SESSION,
      });
    }
    for (let i = 1; i <= 12; i += 1) {
      const path = join(workspace.runDirectory, 'docs', `spec-${i}.md`);
      mkdirSync(join(workspace.runDirectory, 'docs'), { recursive: true });
      writeFileSync(path, `# Cache spec part ${i}\n`);
      carnet.references.add(SESSION, path);
    }
    const report = (name: string) => {
      const path = join(root, `${name}.md`);
      writeFileSync(path, `# ${name}\n\n## Plan\n\n1. x\n`);
      return path;
    };
    carnet.agents.start(SESSION, { name: 'ttl', task: 'Pick the TTL per route', kind: 'plan' });
    carnet.agents.finishWith(SESSION, 'ttl', {
      reportPath: report('ttl'),
      questions: [
        { text: 'TTL for the catalog?', recommendation: '5 min' },
        { text: 'TTL for prices?', recommendation: '1 min' },
      ],
    });
    carnet.agents.start(SESSION, { name: 'cache', task: 'Implement the cache', kind: 'implement' });
    carnet.agents.finish(SESSION, 'cache', {
      reportPath: report('cache'),
      hasQuestions: false,
    });
    carnet.agents.start(SESSION, {
      name: 'cache-check',
      task: 'Review cache',
      kind: 'review',
      target: 'cache',
    });
    const review = carnet.agents.finishWith(SESSION, 'cache-check', {
      reportPath: report('cache-check'),
      findings: [
        { severity: 'blocking', text: 'No lock on refill' },
        { severity: 'to_fix', text: 'Key misses the locale' },
        { severity: 'suggestion', text: 'Rename ttlMs' },
      ],
    });
    carnet.discussions.open(review.agent.id, 'finding', [1]);
    carnet.agents.start(SESSION, { name: 'purge', task: 'Purge on update', kind: 'research' });
  } finally {
    carnet.close();
  }
}

measureAll('fresh');
populate();
measureAll('populated');

const header = ['state', 'hook', 'bytes', '~tokens'];
const rows = measures.map((m) => [m.state, m.hook, String(m.bytes), String(m.tokens)]);
const widths = header.map((title, i) =>
  Math.max(title.length, ...rows.map((row) => row[i]!.length)),
);
const line = (cells: string[]) =>
  cells.map((cell, i) => (i < 2 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join('  ');
console.log([line(header), ...rows.map(line)].join('\n'));
console.log(`home: ${root}`);
