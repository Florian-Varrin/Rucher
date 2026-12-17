# plan

The agent handed in a plan to validate.

<!-- next:ask -->

**Plan.** Once no question is open, show the plan's steps from the summary, adjusted to the answers; the summary is enough, so don't fetch the plan. A plan of `none: no change asked` has nothing to implement: recommend Close. Then ask with `AskUserQuestion`, naming `rucher report <name>` (the whole plan with each answer beside its question) and `rucher report <name> --edit` (opens it in `$EDITOR`) for a human who wants to read it first:
