#!/usr/bin/env node
import { runMain } from 'citty';
import { setupCompletion } from './completion.ts';
import { registerHarnesses } from './harnesses.ts';
import { main } from './main.ts';

registerHarnesses();
await setupCompletion(main);
void runMain(main);
