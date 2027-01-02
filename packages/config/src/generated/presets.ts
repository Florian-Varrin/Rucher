// Generated from docs/presets/*.md by pnpm run build. Do not edit.
import type { BuiltInPreset } from '../preset-registry.ts';

export const BUILT_IN_PRESETS: readonly BuiltInPreset[] = [
  {
    name: 'feature',
    fields: {
      kind: 'plan',
      mode: 'fork',
    },
    text: `How to work from the plan on:

- the plan does its own research: no research step before it;
- implement: cold;
- review: cold, in a loop with the implement, 3 rounds at most;
- when findings are still open after 3 rounds sent back, the reviewer is promoted to implement and finishes the fixes;
- the plan ends with a final verify step, written last, whose \`deps\` are all the other steps;
- the suites of the waves and the risky steps get their verify steps as the plan contract says.`,
  },
];
