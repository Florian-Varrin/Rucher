#!/usr/bin/env node
import { runMain } from 'citty';
import { endAs, run } from './commands/run.ts';
import { setupCompletion } from './completion.ts';
import { registerHarnesses } from './harnesses.ts';
import { processIo } from './io.ts';
import { main } from './main.ts';
import { refuseUnknownFlags } from './unknown-flags.ts';

registerHarnesses();
const [first, ...given] = process.argv.slice(2);
// Before anything reads the options, which are the command's own.
if (first === 'run' && given.includes('--')) endAs(await run(given, processIo()));
await setupCompletion(main);
const refusal = await refuseUnknownFlags(main, process.argv.slice(2));
if (refusal) {
  process.stderr.write(refusal);
  process.exit(1);
}
void runMain(main);
