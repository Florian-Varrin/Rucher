---
'@rucher/carnet': minor
'@rucher/cli': minor
---

`/rucher:next [agent]` handles a finished agent: it shows a short summary of its report, then runs its next action by kind (inject a research or continue it as a plan or an implement, answer a plan's questions and validate its plan, apply an implement and commit it once tested, triage a review's findings). Without a name it takes the first agent of "Waiting on you". `agent_report` gives that summary, read-only. In a terminal, `rucher report <name>` prints an agent's report, looking through the workspace's open sessions, and for a plan agent the plan with each question beside its recommendation and answer; `--edit` opens it in `$EDITOR`, `--path` prints its path. Report sections are found by whole words in their heading, an exact heading first, and a heading inside a code fence is not one.
