# plan

The agent handed in a plan to validate.

<!-- next:ask -->

**Plan.** Once no question is open, show the plan's steps from the summary, adjusted to the answers, without fetching the plan: `agent_inject` of a plan gives only its outline, and `full: true` the whole text, which the main never needs. A plan of `none: no change asked` has nothing to implement: recommend Close. Then ask with `AskUserQuestion`. The question names `rucher report <name>`, which prints the whole plan with each answer beside its question in a terminal, and `rucher report <name> --edit`, which opens the report in `$EDITOR`, so the human can read the plan before choosing:
