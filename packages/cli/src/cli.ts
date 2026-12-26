#!/usr/bin/env node
import { runMain } from 'citty';
import { setupCompletion } from './completion.ts';
import { registerHarnesses } from './harnesses.ts';
import { main } from './main.ts';
import { refuseUnknownFlags } from './unknown-flags.ts';

registerHarnesses();
await setupCompletion(main);
const refusal = await refuseUnknownFlags(main, process.argv.slice(2));
if (refusal) {
  process.stderr.write(refusal);
  process.exit(1);
}
void runMain(main);
