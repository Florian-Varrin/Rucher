# Workflows

A workflow chains agent kinds and says what happens between two steps: it narrows each kind's `then` list to the one transition it chose, so the next step needs no question. An agent launched outside a workflow keeps its whole list. The built-in workflows are in [workflows/](workflows/); kinds are in [agents](agents.md).

| Workflow         | Steps                     |
| ---------------- | ------------------------- |
| `feature`        | plan → implement → review |
| `bugfix`         | plan → implement → review |
| `plan-implement` | plan → implement          |

`feature` has no research step: the plan does its own research, and a separate step would have it done twice. Launch a research on its own when it brings something; its inject brings the report into the main, and a plan forked from the main gets it with the discussion.

## Starting one

```text
/rucher:start <workflow> <task> [--from <kind>] [--fork|--cold] …
```

`agent_start` takes a workflow name where it takes a kind (a workflow never shares a kind's name) and starts the first step, or the step `from` names: `--from implement` skips the plan. The result names the run and its step: `Workflow feature (run 3): step 1/3 plan, next implement (promote)`.

### A chain, inline

A launch from a client can fix its steps itself, with no workflow file: `agent.create` and `launch.suggest` take `then`, the steps after `kind`, each `{kind, via, loop?, mode?, run?}` (`loop` is `{rounds?, exhausted?}`, its `back` is `resume source`). It is checked like a workflow, loops included, and written as the steps of the agent's job (`job_steps`), with no run. It is named after its first kinds (`implement-review`, then `-plus<n>` past two) and shown by its job (`Job 3: step 1/2`). A spawned step is taken by the launch of its kind in that job (`agent_start` with `job` and `kind`): Carnet sets the target and attaches the deliverable of the step before. A step after a loop waits while a round of it is out: naming the job is refused, and a launch that only follows one of its agents, or carries findings, takes no step. A review of `main` takes a step only once the agent before is closed, or when that agent wrote nothing and the step has no loop. A step whose agent is dropped before handing in, or with work never applied, is `skipped`, with the steps that need it, and so is every step left when the session is archived; a job with a step left stays open. Runs already open go on as runs. `then` is refused with a workflow as `kind`, with `workflowRun` and with `from`; `launch.suggest` reports the refusal in `problems` and lists in `chains` the ones the kind's `then` offers (`implement → review`, `implement → review (loop)`), to launch as `then`. Its steps are fixed at launch: between two steps the server asks the supervisor for the step's gesture, as for any run, whether that is a person or an automation; the chain has no autonomy rule of its own.

## Format

A markdown file whose YAML frontmatter holds the steps, and whose body is free notes:

```markdown
---
name: feature-mix
extends: feature # optional: steps merge by index with its own, see below
steps:
  - kind: plan
    run: claude-code/opus
  - kind: implement
    via: spawn # a new agent, briefed with the deliverable before it
    run: claude-code/sonnet
  - kind: review
    via: spawn
    loop: { back: resume source, rounds: 3, exhausted: promote implement }
    then: inject
---
```

- `kind`: a registered kind.
- `via`: `promote` (the same agent, `agent_promote`) or `spawn` (a new agent, `agent_start` with `workflow_run`). Every step but the first has one.
- `then`: the step's own transition, one of its kind's `then`. Without it, the transition is the next step's `via` and kind; on the last step, without it, the agent keeps its kind's whole list.
- `run`: the step's harness, model and effort, the launch level of the [configuration](config.md#resolution). A fork keeps the main's harness and model, so a fork step's `run` may only name the main's own (`RUN_FIXED`) but any [effort](config.md#effort), and the claude-code interface runs the `claude-code` harness only (`HARNESS_UNAVAILABLE`).
- `mode`: `fork` or `cold`, the launch level like `--fork` and `--cold`, which still win when given. Without it, the step takes its kind's default. A step's fork is always a fork of the main, never of the agent before: the main holds the discussion. On a promotion, `mode: cold` starts a new cold agent that takes the old one's place in the run, even when the old one ran cold.
- `loop`: `{ back, rounds, exhausted }`, a step that sends its work back to the agent before it (see below). It works for any pair of steps: a review sends findings back, any other kind sends its deliverable. `rounds` defaults to `autonomy.budget.reviewRounds` (3). `exhausted`, optional, is one of the kind's `then`, taken only when the rounds are spent with work still to send back.

With `extends`, `steps` merges by index with the extended workflow's: each step overrides the fields it sets on the step at the same index, a value such as `run` or `loop` replaced whole, and a step beyond the inherited list is added at the end. A step may then leave out its `kind`, so masking a built-in under its own name to set models takes only the `run` lines (`- {}` keeps a step as it is). A step that names another kind replaces the one below whole, since its `via`, `then`, `run` and `loop` belonged to that kind. The checks run on the merged steps.

Workflows load in the same layers as kinds: the built-in ones, yours in `~/.config/rucher/workflows/*.md`, then the workspace's in `workflows/*.md` of its definition. An invalid one is ignored and reported; it never stops a kind from starting. The checks (`rucher workflows check`, also part of `rucher config check`):

- every step's kind exists and is valid; a workflow never has a kind's name;
- the first step has no `via` and no `loop`, every other one has a `via`;
- `via: promote` needs `promote <kind>` in the step before's `then`, and no harness or model in `run` other than the agent's own, since a promotion keeps them; its effort may differ;
- `mode: fork` needs `via: spawn`, since a promotion keeps its agent;
- a step's `then` is one of its kind's, and leads to the next step when there is one;
- `loop` goes on a `via: spawn` step that has a step before it, with `back: resume source`, which its kind has in its `then`, and an `exhausted` among them too, other than `resume source`;
- `extends` never loops.

## How a run moves

Carnet keeps each run in `workflow_runs`, with the workflow as launched, its current step and agent, and the rounds its loop sent back; each agent of a run knows its run and step.

- **Between two steps, you always make the step's gesture**: read, validate, triage or apply. `/rucher:next` then leads with the run's transition, marked Recommended: `agent_promote` to the next kind, or `agent_start` with `workflow_run` for a spawned one. Close and Later stay beside it, Modify is free text, and the kind's other `then` steps wait behind **More options (e)** under "Alternatives, off the workflow". An agent's own recommendation shows in the summary without changing the transition.
- **A spawned step** gets the open deliverable of the step before in its brief (its "For the main", its plan, its findings still open) and, when its kind needs a target, that agent as target. The agent before keeps waiting for its own gesture: an implementer reviewed in a run is still applied afterwards.
- **A promotion off the path** (an alternative behind More options, or `e`) takes the agent out of the run, which stops there.
- **A run ends** when the agent of its last step closes. Before that, closing the current agent stops a run whose next step is a promotion; a spawn can still start from the closed agent's deliverable.

## Loops

A loop step goes back and forth with the step before, the same agent on each side: the implementer keeps its context, the reviewer knows what it asked. Any pair of steps can loop; the step that loops (the looper) takes the agent before it as its target, any open agent of the session, a plan or a report as well as a worktree (a looping kind has `resume source` in its `then`, which makes `target: required`).

- **A round** is one send-back from the looper to its target. A review sends findings back, decided `sent`. Any other kind sends its deliverable (its "For the main", its plan, its answers, and the report's path) with `agent_step sent_back` (a server client's `agent.next` with a `send-back` option), plus what the supervisor adds as `note`; the target is moved back to work with that message. The looper stays open, waiting on its target, and the round is counted (`rounds`, default `autonomy.budget.reviewRounds`). For a kind with no findings, the run's next step leads the options, unless the agent recommends `resume source` at `agent_done` (its contract tells it to when it wants another round). Once `rounds` are spent, send back no longer shows.
- **Both agents are held** while the loop runs. While the target reworks, promoting the looper, launching an agent on it and applying it are refused; a message to it goes through. The target is held from the looper's start to the end of the loop: only its own work in progress, Back to the looper, Close, Later and Modify are offered, and apply, promotion and new agents targeting it are refused with `TARGET_HELD`. The hold ends when the run moves on or ends, when the looper closes, or when all the looper's findings are deferred.

1. The reviewer's findings come to triage with `send back` first while rounds are left. A round that sends findings back keeps the reviewer open, waiting on the implementer (`→ <implementer>`).
2. The implementer fixes them and finishes; its next step is **Back to the reviewer**, resumed with `SendMessage`. If the implementer is closed instead (committed or dropped), the reviewer stops waiting and offers **Back** itself, the run's own step right after it.
3. The reviewer reviews again. Once `rounds` are spent, `send back` no longer shows.
4. With `exhausted: promote implement`, once `rounds` are spent, the findings still open come to triage with **Promote to implement** first: the reviewer keeps the ones to fix (`promoted`), then `agent_promote` starts an implement agent in the implementer's worktree (a reviewer that ran cold keeps its conversation, harness and model in a server session; in an interactive one a new agent replaces it). The implementer is dropped, its worktree going on with the new agent, which fixes the kept findings, listed in its brief, then is applied. On a last step, the run ends there. A loop that ends clean never takes `exhausted`.
5. The loop ends when a triage sends nothing back, or when the human picks the step's next step instead of sending a round back. The run then goes on with its next step, whose brief gets the findings still open, or ends when there is none.
