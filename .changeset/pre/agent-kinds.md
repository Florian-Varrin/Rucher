---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Give every agent a kind (research, analyze, implement, review) with its own contract, report and final action: launch skills `/rucher:research`, `analyze`, `implement` and `review`, final actions through `/rucher:finish` or its shortcuts `inject`, `validate`, `apply` and `triage`, cold `research` and `review` agents, new tools for questions, answers, inject, promote and review findings, and a PreToolUse guard that denies what a kind forbids. The status pane shows each agent's kind and next action, `--kind` filters `status` and `log`, and a Main line shows from hooks when the main agent works, waits on you or failed. The workspace now comes from `--ws`, `RUCHER_WS`, the run directory or a picker, never from a repo, and every session needs one. Schema v11 removes sessions without a workspace that hold nothing, and stops on the others.
