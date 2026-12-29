# Next actions

`/rucher:next` calls `agent_report`, which ends with the steps for the agent's state, built by Carnet from these files: the text of the gesture the agent waits for, then one list of options from the `then` steps that still apply, the agent's recommended one first, then the gestures every agent has (Modify, Close, Later). One `AskUserQuestion` holds four options: Carnet lays out the first page as the recommended step, Close, Later and, when more remain, **More options (e)**, whose part lists the rest ([more](more.md)); Modify is the question's free text. A finished review's `then` steps are the routes of its findings instead. See [agents](../agents.md#how-an-agent-ends).

Each file is generated into `packages/config/src/generated/next-actions.ts`. The text before the first `<!-- next:<part> -->` marker is for human readers only. In the parts, `{{kind}}` and `{{Kind}}` stand for the kind a step names, `{{target}}` for the agent's target, `{{routes}}` for the routes of a review's findings, and in a job's chain `{{run}}`, `{{agent}}`, `{{round}}`, `{{rounds}}` and `{{worktree}}` for the job, the other agent of a loop, its rounds, and the worktree hint of a kind that works in one.

In a session of the [Rucher server](../server.md), the server runs the agents: a part `<part>_server`, when the file has one, replaces `<part>` there, with `agent_create`, `launch_propose`, `agent_modify` or a `note` the server sends in place of a launch or a `SendMessage`.

- Gestures: [question](question.md), [plan](plan.md), [read](read.md), [triage](triage.md), [apply](apply.md), and [deliver](deliver.md) in place of apply when an agent's `deliver` keeps its worktree or sends it to its own branch. `{{branch}}` and `{{base}}` stand there for the agent's branch and the main checkout's.
- `then` steps: [inject](inject.md), [promote](promote.md), [spawn](spawn.md), [resume source](resume-source.md), [waves](waves.md). `none` shows as Close.
- A `spec-index` agent: [spec](spec.md), alone.
- Every agent: [modify](modify.md), [close](close.md), [later](later.md), [more](more.md).
- An agent blocked by its environment: [blocked](blocked.md), alone, with `{{cause}}` for the cause it gave.
- An item under discussion: [discuss](discuss.md), first, with `{{items}}` for its header (`R <n>/<total>` or `Q <n>/<total>`).
- An agent on a step of a job: [step](step.md); `promote`, `spawn` and `resume source` have a `job` part, the job's wording of the same step (on a loop with no findings, `resume source` is the round sent back with `agent_step sent_back`).
