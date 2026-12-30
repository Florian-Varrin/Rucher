import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApplyEngine } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { createMachineMonitor } from '@rucher/system';
import { startServer } from '../src/index.ts';
import { Runners } from '../src/runners.ts';
import { fakeHarness } from './fake-harness.ts';
import { calmMachine } from './calm-machine.ts';
import { roomy } from './roomy.ts';

// A server that ends job 1 and is killed on the way, at the point named.
const [root, session, point, pidFile] = process.argv.slice(2) as [string, string, string, string];
writeFileSync(pidFile, String(process.pid));

const die = () => {
  process.kill(process.pid, 'SIGKILL');
  return new Promise<never>(() => undefined);
};
// The first thing asked once the end is recorded, before the user is told.
if (point === 'recorded') Runners.prototype.atWork = die as unknown as () => boolean;
if (point === 'told') ApplyEngine.prototype.dropReviewRefs = die;
// Every commit is there, and nothing of what follows is done.
if (point === 'made') Object.assign(ApplyEngine.prototype, { settleCommit: die });

const socketPath = join(root, 'run', 'child.sock');
await startServer({
  env: process.env,
  version: '0.0.0-test',
  harness: () => fakeHarness(),
  history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
  socketPath,
  pollMs: 20,
  idleMinutes: 0,
  decider: roomy,
  machine: calmMachine(createMachineMonitor()),
  closeTimeoutMs: 1_000,
  log: { path: join(root, 'child.log'), write: () => undefined },
});
const client = await connectOrSpawn({ socketPath, clientInfo: { name: 'child' } });
await client.request('session.resume', { session });
await client.request('job.done', { session, job: 1, summary: 'Whole', commit: true });
process.exit(1);
