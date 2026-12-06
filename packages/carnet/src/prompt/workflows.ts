// Generated from docs/workflows/*.md by pnpm run build. Do not edit.
import type { BuiltInWorkflow } from '../workflow-registry.ts';

export const BUILT_IN_WORKFLOWS: readonly BuiltInWorkflow[] = [
  {
    name: 'bugfix',
    source: `---
name: bugfix
steps:
  - kind: plan
  - kind: implement
    via: promote
  - kind: review
    via: spawn
    loop: { back: resume source }
    then: inject
---

A fix whose cause is known well enough to plan it: plan, implement in a worktree, then an independent review, with findings sent back for up to \`autonomy.budget.reviewRounds\` rounds.`,
  },
  {
    name: 'feature',
    source: `---
name: feature
steps:
  - kind: research
  - kind: plan
    via: promote
  - kind: implement
    via: promote
  - kind: review
    via: spawn
    loop: { back: resume source }
    then: inject
---

A feature from its question to its review: the same agent researches, plans and implements, keeping what it found; a new reviewer reads the diff before it is applied. Findings go back to the implementer for up to \`autonomy.budget.reviewRounds\` rounds, the reviewer resumed each time; what is left is fixed in the main.`,
  },
  {
    name: 'plan-implement',
    source: `---
name: plan-implement
steps:
  - kind: plan
  - kind: implement
    via: promote
---

Plan, then implement with the same agent. Typical use: a step of a larger plan that needs planning first.`,
  },
  {
    name: 'spike',
    source: `---
name: spike
steps:
  - kind: research
---

One research agent; its report comes back to you with every next step of research.`,
  },
];
