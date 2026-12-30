// Run as its own process, so a message can kill the server at a chosen point of its delivery.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { flushCompileCache } from 'node:module';
import { join } from 'node:path';
import type { RunnerInput } from '@rucher/protocol';
import { createMachineMonitor } from '@rucher/system';
import { startServer } from '../src/index.ts';
import { type FakeRunner, fakeHarness } from './fake-harness.ts';
import { calmMachine } from './calm-machine.ts';
import { roomy } from './roomy.ts';
import './setup.ts';

flushCompileCache();
const root = process.env['RUCHER_HOME']!;
const [killAt, marker] = process.argv.slice(2);
const transcript = join(root, 'transcript.jsonl');
const die = () => process.kill(process.pid, 'SIGKILL');
const record = ({ id, text }: RunnerInput) =>
  appendFileSync(transcript, `${JSON.stringify({ id, text })}\n`);

const harness = fakeHarness();
const wrap = (runner: FakeRunner) => {
  const send = runner.send.bind(runner);
  if (killAt === 'close') runner.close = () => Promise.resolve(die()).then(() => {});
  runner.send = async (input) => {
    const marked = marker !== undefined && input.text.includes(marker);
    if (marked && killAt === 'send') die();
    // The marked message waits, as one sent during a turn.
    runner.holding = marked && (killAt === 'held' || killAt === 'stop');
    // The model has it, and the server never hears so.
    if (marked && killAt === 'slow') {
      runner.holding = true;
      await send(input);
      setTimeout(() => {
        record(input);
        void runner.read('prompt');
      }, 500);
      return;
    }
    if (!runner.holding) record(input);
    if (marked && killAt === 'read') die();
    await send(input);
    if (marked && killAt === 'held') die();
  };
  return runner;
};
const start = harness.start.bind(harness);
const resume = harness.resume.bind(harness);
const fork = harness.fork!.bind(harness);
harness.start = (opts) => wrap(start(opts) as FakeRunner);
harness.resume = (id, opts) => {
  if (killAt === 'broken') throw new Error('not today');
  return wrap(resume(id, opts) as FakeRunner);
};
harness.fork = (parent, opts) => wrap(fork(parent, opts) as FakeRunner);

const server = await startServer({
  env: process.env,
  version: '0.0.0-test',
  harness: () => harness,
  history: () => {
    const lines = existsSync(transcript) ? readFileSync(transcript, 'utf8').trim().split('\n') : [];
    const messages = lines.map((line) => ({
      ...(JSON.parse(line) as { id: string; text: string }),
      role: 'user' as const,
      context: [],
    }));
    return Promise.resolve({ messages, start: 0, total: messages.length });
  },
  socketPath: join(root, 'run', 'server.sock'),
  pollMs: 20,
  idleMinutes: 0,
  decider: roomy,
  machine: calmMachine(createMachineMonitor()),
});
process.on('SIGTERM', () => void server.stop().then(() => process.exit()));
process.stdout.write('ready');
