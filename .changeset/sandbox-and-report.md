---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Handle a finished agent with `/rucher:report`, which replaces `/rucher:finish`. It first shows a short summary of the report from the new read-only `agent_report` tool, then runs the agent's next action. Research and analyze agents can get a throwaway sandbox under `<run directory>/sandboxes/`. The guard lets them write, install and commit there, never push, and Carnet removes the folder when the agent closes. Schema v13 adds the `sandbox` column. The guard now also catches `git -C <dir>` and `git -c` writes from read-only agents. `agent_start` requires a kind and refuses a worktree on any kind but implement, so a forgotten kind no longer yields a read-only agent. Questions about how something works now go to research agents. An analyze agent is for a wanted change, and answers a question that asks no change with `Plan: none`. Claude Code's line under the prompt no longer repeats the rucher label, while `rucher statusline` keeps it.
