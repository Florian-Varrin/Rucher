import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { join, resolve } from 'node:path';
import { afterAll, expect, type RunnerTask } from 'vite-plus/test';
import { addCoverage } from './links.ts';
import { recordReads } from './record-reads.ts';

const folder = mkdtempSync(join(process.env.LINKED_TESTS_OUT!, 'file-'));
// The node processes a test starts write their own coverage there.
const children = join(folder, 'children');
mkdirSync(children);
process.env.NODE_V8_COVERAGE = children;

const root = resolve(import.meta.dirname, '../..');
const reads = recordReads(root);

const session = new Session();
session.connect();
session.post('Profiler.enable');
session.post('Profiler.startPreciseCoverage', { callCount: false, detailed: false });

const passed = (task: RunnerTask): boolean =>
  task.type === 'test'
    ? task.result?.state === 'pass'
    : task.result?.state !== 'fail' && task.tasks.every(passed);

// eslint-disable-next-line no-empty-pattern -- Vitest reads the first argument as fixtures.
afterAll(({}, file) => {
  const whole = file.tasks.every(passed);
  const test = expect.getState().testPath;
  const read = [...reads];
  session.post('Profiler.takePreciseCoverage', (error, coverage) => {
    if (error) throw error;
    const ran: Record<string, string[]> = {};
    addCoverage(ran, coverage.result, root);
    writeFileSync(join(folder, 'own.json'), JSON.stringify({ test, whole, reads: read, ran }));
  });
});
