---
'@rucher/carnet': minor
'@rucher/cli': minor
---

The analyze kind is now called plan. Launch it with `/rucher:start:plan`, which replaces `/rucher:start:analyze`, with no alias; schema v14 migrates existing analyze agents to plan (`[pl]`). In a Rucher session, the main agent can no longer use the built-in Plan subagent. It can't enter plan mode while a plan agent waits for its fork, and it can't launch an agent with a subagent type that doesn't fit its kind. Each fork now pairs with the agent its launch names, so an agent registered ahead never captures another launch.

Handle a finished agent with `/rucher:report`, which replaces `/rucher:finish`. It first shows a short summary of the report from the new read-only `agent_report` tool, then runs the agent's next action. For a research agent, it asks whether to inject it or continue it. `agent_promote` turns a research agent into plan or implement, so one agent can go from research to plan to implement. It now requires the target kind.

Questions about how something works go to research agents. A plan agent is for a wanted change, and answers a question that asks no change with `Plan: none`. Research and plan agents can get a throwaway sandbox under `<run directory>/sandboxes/`. The guard lets them write, install and commit there, never push, and Carnet removes the folder when the agent closes (schema v13). The guard also catches `git -C <dir>` and `git -c` writes from read-only agents.

`agent_start` requires a kind, and refuses a worktree on any kind but implement. Any agent waiting on another one now shows under "Waiting on agents", whatever its status, and no longer counts as running. Claude Code's line under the prompt no longer repeats the rucher label, while `rucher statusline` keeps it.

"Waiting on you" now puts 🧪 test first, since an applied agent ties the main repo up, then answer, validate, triage, apply, inject and the rest. Inside each group, the agent waiting longest since its last status change comes first (schema v15). After `agent_step applied` or `tested`, the agent shows right away under test instead of behind a Main line. A `queue_reorder` pin shows as `1.📌` and ends once its agent's status changes.
