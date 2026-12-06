# Next actions

`/rucher:next` calls `agent_report`, which ends with the steps for the agent's state, built by Carnet from these files: the text of the gesture the agent waits for, then one list of options from the `then` steps that still apply, the agent's recommended one first, then the gestures every agent has (Modify, Close, Later). A finished review's `then` steps are the routes of its findings instead. See [agents](../agents.md#how-an-agent-ends).

Each file is generated into `packages/carnet/src/prompt/next-actions.ts`. The text before the first `<!-- next:<part> -->` marker is for human readers only. In the parts, `{{kind}}` and `{{Kind}}` stand for the kind a step names, `{{target}}` for the agent's target, and `{{routes}}` for the routes of a review's findings.

- Gestures: [question](question.md), [plan](plan.md), [read](read.md), [triage](triage.md), [apply](apply.md).
- `then` steps: [inject](inject.md), [promote](promote.md), [spawn](spawn.md), [resume source](resume-source.md), [waves](waves.md). `none` shows as Close.
- Every agent: [modify](modify.md), [close](close.md), [later](later.md).
