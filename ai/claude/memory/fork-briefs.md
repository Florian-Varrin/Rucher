---
name: fork-briefs
description: What every fork prompt in this repo carries besides its kind's contract
metadata:
  type: feedback
---

A fork prompt for this repo carries, besides its kind's contract and task:

- a line forbidding writes to real local data (Carnet database, Rucher config and state, Claude Code config), with tests on temporary `RUCHER_HOME` and `CLAUDE_CONFIG_DIR`;
- for Carnet tools, hooks or workflow steps, the "logic in Carnet, few model tokens" rule (`ai/common/decisions.md`);
- the base commit, taken from the branch the work lands on (`develop`, unless the work targets another branch).

**Why:** the human runs other sessions on the same real data, and asked that this constraint reach every fork; forks don't always read `ai/common/` before acting.

**How to apply:** add these lines when writing the prompt, even for research and plan agents that only read.
