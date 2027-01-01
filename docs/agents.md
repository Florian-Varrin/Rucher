# Agents and kinds

The main agent of a session hands work to agents: forks that see the conversation, or cold agents that don't. Every agent has a kind, which sets what it may do, the shape of its report, and the next action you trigger once it is done. The rules the main agent follows are in [workflow.md](workflow.md); each kind's full contract is in [kinds/](kinds/).

## The built-in kinds

| Kind         | Tag    | Role                                                    | Writes code                  | Runs as                     | Waits on you as            | Next action                                                                    |
| ------------ | ------ | ------------------------------------------------------- | ---------------------------- | --------------------------- | -------------------------- | ------------------------------------------------------------------------------ |
| `research`   | `[rs]` | answers one question from the code, the docs or the web | no                           | fork, or cold with `--cold` | 👀                         | inject: its "For the main" summary enters the main agent's context             |
| `plan`       | `[pl]` | plans a task and asks its open questions                | no                           | fork, or cold with `--cold` | ❓ with questions, else 👀 | validate: answer the questions, then implement, modify, close or keep the plan |
| `implement`  | `[im]` | implements a task in its own worktree                   | yes                          | fork, or cold with `--cold` | 📥, or ❓ with questions   | apply: the worktree's diff lands in the main repo, then test and commit        |
| `review`     | `[rv]` | reviews an implement agent's diff, or the main repo     | no                           | cold, or fork with `--fork` | 👀                         | triage: fix each finding (sent back, in main or by a new agent), or ignore it  |
| `verify`     | `[vf]` | runs the tests and the application, fixes the small     | in its own worktree          | cold                        | 👀, 📥, or closes itself   | triage what it hands back, then apply its fixes                                |
| `free`       | `[fr]` | does its task and declares what it hands in             | in a worktree given at start | fork, or cold with `--cold` | from what it declares      | from what it declares: read, validate, triage or apply                         |
| `spec-index` | `[si]` | reads a spec folder and hands in its index              | no                           | cold                        | 👀                         | accept, send back or close: [writing an index](specs.md#writing-an-index)      |

Every agent is started with its kind. Gathering information (how something works, why it behaves so, what exists) goes to research, even when a fix is likely afterwards. Plan is for a change whose approach must be planned. A plan agent is always a Rucher agent, fork or cold, never Claude Code's built-in `Plan` subagent or plan mode.

## Kind definitions

Each kind is a markdown file whose YAML frontmatter says what it does and whose body is its contract, the prompt the agent works under. The built-in kinds come from [kinds/](kinds/):

```markdown
---
name: security-review
extends: review # optional: every field not set here comes from it
abbr: sr # tag in the status pane, [sr]
mode: cold # fork | cold: the default, changed at launch
access: read-only # read-only | isolated, or a list whose first value is the default
target: required # required | none (default): works on another agent or main[:<range>]
produces: [findings] # a fixed list, { declared: [report, plan] } or { declared: all }
supervisor: [triage] # gestures awaited, in order: read, question, plan, apply, triage
then: [resume source, inject, none] # next steps, the first is the default
deliver: { level: apply, target: main } # isolated kinds: how far the code goes
level: 3 # 1 (light) to 4 (very heavy): its agents' load, else 1 read-only and 2 isolated
---

You review the worktree for security: injections, secrets, authorization…
```

`then` takes `inject`, `resume source`, `apply`, `promote <kind>`, `spawn <kind> [with accepted]`, `waves` and `none`. A kind with a declared deliverable may leave out `supervisor` and `then`: they follow what the agent declares. An empty body keeps the contract of the kind it extends.

Kinds load in layers, each replacing a same name below it: the built-in ones, yours in `~/.config/rucher/kinds/*.md`, then the workspace's in `kinds/*.md` of its definition. `extends` inherits field by field; a list is replaced whole. A definition that fails its checks is ignored and reported, and its name falls back to the valid definition below it, so a broken override of `review` leaves the built-in review in place.

In a server session the same files are read and written by `kinds.show`, `kinds.check`, `kinds.save`, `kinds.customize`, `kinds.rename` and `kinds.delete`. The Settings Agents page uses those methods: a built-in stays read-only until Customize, and the file preview is what `kinds.check` returns. A built-in is read-only, prompt included. Customize writes the masking version under the same name, with `extends` that name and nothing else, so an untouched prompt follows later updates of the original. The editor still shows that inherited prompt while the file body is empty. Saving a prompt that still matches the original does not copy it. The first time the prompt is changed, Rucher keeps the original in its state folder. If that original then changes, `kinds.show` sets `originalChanged` and gives the differences; `kinds.original` takes `keep` (Keep mine) or `take` (Take the new one). A file that fails its checks, including a missing base, is shown with its error, `raw` and `valid: false`; a form save is refused until it is fixed, and `save` with `raw` is the way to fix it. `rename` is refused while another kind, a preset or a `run.<name>` key still uses the old name. The Agents page can rename a personal type; a refusal shows that reason and the type stays selected. A raw save whose declared name differs from the name being saved is refused and points to Rename. Each change answers an `undo` token, which `kinds.undo` takes to put the files back as they were, the kept original included; it is refused once one of them changed, and after a server restart. The checks (`rucher kinds check`):

- every field is known and valid, and `abbr`, `mode`, `access` and `produces` are set; `supervisor` and `then` too for a fixed deliverable;
- `produces: [changes]` needs `access: isolated` only, and declared changes need `isolated` in `access`;
- `then: apply` needs `changes` among the deliverables, `waves` a plan, `resume source` needs `target: required`;
- each `supervisor` gesture needs its deliverable: `read` a report, `question` questions, `plan` a plan, `apply` changes, `triage` findings;
- `promote` and `spawn` name a kind that exists, a kind never promotes to itself, and spawns never loop through kinds that wait for no gesture;
- `deliver` needs `changes` among the deliverables, and `pr` needs target `task` or `own`; target `own` takes no `apply` level;
- a kind never extends one whose deliverable is `{ declared: all }`;
- a kind whose `extends` chain ends at a built-in runs as that built-in's cold agent, so its `access` never goes beyond that built-in's, and a kind with `mode: cold` needs such a built-in.

When an agent starts, Carnet keeps the resolved definition of its kind on it, and again at each promotion: editing a kind later never changes an agent already launched. `agent_start` and `agent_promote` take any registered kind. What an agent may write, how it launches, its target, its sandbox and the kinds it is promoted to follow that definition: `access`, `mode`, `target`, `produces` and the `promote` steps of `then`. Its tag in the status pane and the journal is that definition's `abbr`, and no agent name may hold the name or `abbr` of any registered kind. A kind with no built-in in its `extends` chain has no cold agent, so it runs as a fork only; your own kind named `verify` is such a kind, unless it says `extends: verify`. Its status when done and its next actions follow its deliverable ([How an agent ends](#how-an-agent-ends)). The contract an agent receives is its definition's body, else the nearest one up its `extends` chain.

## How an agent ends

An agent ends by handing in a **deliverable**: a report, questions, a plan, findings or changes (made in its isolated space, a git worktree for code). A kind either fixes it (`produces: [questions, plan]`) or lets the agent declare it at `agent_done` with `produced`, among a list (`{ declared: [report, plan] }`) or anything (`{ declared: all }`). Carnet refuses a declaration outside that list, a `questions` list from a kind whose `produces` does not include them, and changes from an agent that runs read-only. `has_questions` only marks that the report asks questions outside that list.

Any agent may end without its deliverable when its environment keeps it from working: `agent_done` with `blocked: { on: 'environment', cause, tried }`, the cause on one line, and nothing else handed in. Every agent is told so once, in its start context and its brief, so it stops instead of working around the problem (disabling a test, changing a config) and handing in a wrong result. Carnet appends a `## Blocked: environment` section to its report, and the agent waits 🚧 blocked in "Waiting on you", right after the tests, with `unblock` and its cause. `/rucher:next` shows the cause and what it tried, and offers Resume once you fixed the environment (`agent_step answered`, then `SendMessage`), Close or Later.

Each deliverable waits for one **gesture** from you, in this order when there are several: questions → `question`, plan → `plan`, report → `read`, findings → `triage`, changes → `apply`. A kind may list them in `supervisor`; with a declared deliverable they follow what the agent declared. The status follows: ❓ answer while questions are open, then 📥 apply for changes, 👀 review otherwise; "Waiting on you" shows the gesture as validate, inject, triage or apply. At each `agent_done`, a worktree with no uncommitted change, no untracked file and no commit since its base drops the `apply` gesture: any other gesture the agent has still comes, and when none is left it waits 👀 review, shown as `close`, with Close the recommended step. A `deliver: isolated` agent is not checked.

After the gesture comes one of the kind's **`then`** steps, alternatives in order. A step that does not apply is left out: `inject` when the report has no "For the main" section or plan to give (so never on a review), `apply` without a worktree, with nothing changed in it or once applied, `resume source` once the target is applied or closed, `waves` without a plan of two steps or more, `promote` or `spawn` of a kind that no longer exists, and any step the session's interface cannot run (Claude Code never runs `waves`). The first step left is the default, unless the agent recommends another at `agent_done` with `recommended_then` (`{ then, reason }`): it is shown as Recommended, with its reason in the summary, and ignored with one line in the `agent_done` result when it does not apply. When the step left out is the `inject` that would have led and the agent recommended no other, Close leads; it also leads for a review with no finding, unless its Verdict says "Needs rework". A kind with a declared deliverable and no `then` gets the steps that fit it: inject for a report or findings, apply for a worktree, a promotion to each kind whose deliverable goes further and that takes no target, a spawn of each kind that works on a target when it hands in a worktree. Nothing declared leaves only `none`.

- `inject` feeds the deliverable to the main, as is or summarized. It never closes the agent: Close is its own step. A server client's `agent.next` `inject` and `summarize` inject and close in one call.
- `promote <kind>` continues the same agent as another kind, and takes a target when that kind requires one, the same as a start, never the agent itself; a kind that takes none drops the previous target; `spawn <kind>` starts a new one on it (the target, when that kind needs one), and the spawning agent keeps waiting for its own gesture: an implement agent can be reviewed before it is applied.
- `resume source` sends the work back to the agent this one works on.
- A review's `then` steps are the routes of its findings: `resume source` is send back, `inject` is in main, `spawn <kind>` a new agent, `promote <kind>` the reviewer itself, which keeps the finding and fixes it once promoted (a review promoted to implement works in the worktree of the agent it reviewed, which is dropped; in an interactive session, a cold review is replaced by a new implement agent). Each finding gets the reviewer's route while it still applies, else the first that applies.

Every agent also offers **Modify** (send it changes, as the question's free text), **Close** and **Later**; `none` shows as Close. A question holds four options: the recommended step, Close, Later, then **More options (e)** when others remain. Later also works per item: a finding deferred, or a question answered `later`, stays open for the next time.

### Tests

Full test suites are for `verify` agents. An `implement` runs only the tests linked to its change, whatever a brief, a finding or a message asks, and an orchestrator runs neither a suite nor a build. In a plan, a wave of a single step other than the last leaves its suite to the next verify. The exact rules are in the [kinds](kinds/).

### Verify

A `verify` agent checks by running what a review only reads. It is cold, at level 3, in a worktree that starts from what the checkout holds, applied and uncommitted work included, so the configured `deliver` does not move it (`deliver` at launch still does). Started by hand in a terminal session, Carnet gives the commit to create that worktree from. It runs the build, the checks and what its brief asks (a part, the suite of a wave, or the final check, the default), opens the application when that helps, fixes what it judges small and says why, and hands in a report, findings for what is big, and its fixes as changes.

Findings are triaged first, then the changes applied: triaging does not close an agent whose changes still wait, and a deferred finding holds them until decided. With no finding, its changes go straight to 📥 apply. With neither findings nor changes it closes by itself, its report kept. As a step of a job, it also holds what comes after it and sends big findings back to their implement ([Verify steps](server/jobs.md#verify-steps)).

`free` is the general case: read-only by default, in a worktree when started with one, its deliverable declared at the end and its next steps from it. No kind extends it.

## How far the code goes (`deliver`)

An agent that works in a worktree has a `deliver`: a level and a target, resolved at launch and kept on the agent with its kind.

| Level      | What happens                                                                          |
| ---------- | ------------------------------------------------------------------------------------- |
| `isolated` | nothing is applied: the agent waits under 👀 keep, and Close keeps its branch         |
| `apply`    | the worktree lands in the main repo uncommitted, then test, then Commit (the default) |
| `commit`   | applied and checked, then Commit right away, Test first as the alternative            |
| `pr`       | committed on the agent's own branch, pushed, then opened as a PR                      |

| Target | Where the code lands                                                                                           |
| ------ | -------------------------------------------------------------------------------------------------------------- |
| `main` | your checkout (the default)                                                                                    |
| `own`  | the agent's own branch, never applied: the main commits there after your gesture, then pushes and opens the PR |
| `task` | the job's destination branch, in a server session: refused for a job without one, and never with `pr`          |

In a job with a destination, its agents and reviews read the destination's folder, not your checkout: a review of a range (`main:<from>..<to>`) is read there, and read-only agents never write in it. A plan step for a repo that has neither the destination branch nor its starting point is refused.

In a server session you ask for a branch in words, and the session [sets the job's destination](server/jobs.md#a-jobs-destination). On `task`, the server applies, checks and commits in the folder that has the destination's branch checked out, never in your checkout unless that is the one. While that folder is on another branch, apply and commit are refused. While it is in the middle of a rebase or a bisect of that branch, apply, commit and launches are refused, naming it: finish or abort the rebase there, or run `git bisect reset`. If such a folder was deleted, Rucher drops git's record of it, and only that one, once every commit the record holds is in a branch; otherwise it names them: make a branch of each and try again. A folder made again without its `.git` counts as deleted; one that holds files is yours to delete or move first. If the folder is removed, take the work back and apply it again: nothing is committed from it. Work the branch does not hold after a commit by hand stays applied and keeps its worktree.

Written `deliver: isolated` (a level on `main`) or `deliver: { level: pr, target: own }`. It resolves like `run`: the kind's `deliver` (`{ level: apply, target: main }` for `implement` and for a `free` agent with a worktree), then the [configuration](config.md) (`deliver.kinds.<kind>`, the nearest kind of its `extends` chain first, else `deliver`), then `deliver` at `agent_start` or `agent_promote`, which the main passes only when you name it. An agent without a worktree has none. `pr` on `main` and `apply` on `own` are refused.

Each step is one of your gestures, carried out by the main: `deliver` says how far, the gestures say who. On `own` the agent never commits: after your Commit the main commits in its worktree with the report's commit message and calls `agent_step committed`. At level `commit` the agent closes and its branch stays for you. At level `pr` it waits for one question, showing the branch and the base: **Push and open the PR**, **Push only** or **Not yet**. The main runs `git push -u origin <branch>` and `agent_step pushed`, then `gh pr create`, fed by `rucher report <agent> --commit-message` and `--pr-body` (its Done, To test and Risks sections), and `agent_step pr` with the PR's URL, which closes the agent and keeps the link in the journal. Only a branch under `branches.prefix` is ever committed or pushed, never the main checkout's, and never without a base: otherwise the steps say not to and tell you why. `rucher sessions clean` keeps an `own` branch committed without a PR, even with `--force`. The base of the PR is the main checkout's branch when the agent started, kept with its `deliver`. Every value the steps put in a shell command (agent, worktree, branch, base) comes single-quoted, and the commit message goes on stdin (`rucher report <agent> --commit-message | git commit -F -`).

## Launch

You launch agents; the main agent never does on its own. In Claude Code, one command launches every kind, custom ones included:

```text
/rucher:start <kind> <task> [--fork|--cold] [--model <model>] [--effort <level>] [--sandbox <name>] [--worktree] [--deliver <how>]
```

| Option             | Effect                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `--fork`, `--cold` | the mode, when it differs from the kind's `mode` (review is cold by default, the other built-ins fork)                                     |
| `--model`          | a cold agent's model, over the [configuration](config.md)                                                                                  |
| `--effort`         | how hard the model thinks, over the [configuration](config.md#effort)                                                                      |
| `--sandbox <name>` | a throwaway folder a read-only agent may build and run things in, removed when it closes                                                   |
| `--worktree`       | a git worktree for a kind whose `access` allows one besides read-only (`free`); implement gets one by default, when you allow worktrees    |
| `--deliver <how>`  | how far an isolated agent's code goes: `isolated`, `apply`, `commit`, `commit own` or `pr own` ([deliver](#how-far-the-code-goes-deliver)) |

A kind that works on a target takes it first: `/rucher:start review <agent | main[:<range>]>`, on an implement agent waiting to be applied, on the uncommitted changes of the main repo, or on a commit range. Asking in words ("start a research on …") works the same way.

The skill takes a kind and nothing else, and registers the agent with `agent_start` (Carnet refuses a start without a kind, an unknown one, naming the known ones, a worktree on a read-only kind, and no worktree for a kind whose `access` starts with `isolated`, unless `isolated: false` keeps it in the main repo), and Carnet returns the exact launch in a `Launch:` line: a fork, or the cold agent of the kind's built-in root, the end of its `extends` chain (`rucher:review` for a `security-review`). No agent definition is generated per custom kind. The contract never goes through the prompt: a fork gets it from its start hook and `agent_brief`; a cold agent has its root's contract in its definition, and a kind with a contract of its own gets that one from `agent_brief`, which says it replaces the definition's.

A **fork** inherits the conversation, so it knows what was decided. A **cold agent** sees nothing of it: it starts from a mission the main writes and what the main attaches by reference, which it reads with `agent_brief` ([briefs and references](references.md)), so its view isn't shaped by the author's reasoning. That's why a review is cold by default. A fork also costs more: it starts at the size of the main conversation and reads it again on every turn, where a cold agent starts small. `rucher log` shows each agent's token use when it finishes, so the two can be compared. A cold plan or implement agent suits a task that is written down (a validated plan, findings, a spec); in a server session its promotion keeps it and its conversation, in an interactive one a new agent takes over, briefed with its report (see [Promoting an agent](workflow.md#promoting-an-agent)).

## Reports and next actions

When an agent is done it waits in "Waiting on you" with its next action (see [the status pane](status-pane.md)). The main agent only says `<name> finished, report ready`, and does nothing with the report until you ask:

```text
/rucher:next [agent] [--text]
```

or in words: "auth report", "inject auth", "validate cache", "ask me the questions of cache in text", "apply webhook", "triage the review of webhook", "handle the next one". `/rucher:next` shows a short summary of the report, built by Carnet from the sections the kind's contract requires, then the gesture the agent waits for and its next steps, from [actions/](actions/): the options come from its kind's `then`, its recommended one first, then Close and Later, the rest behind More options (e), and Modify as free text. Without a name it takes the first agent of "Waiting on you", the one the status line shows after `next:`. Questions and findings come one at a time by default, through Claude Code's question dialog; a review's findings come in two passes, first what to do with each, then how to fix the ones chosen for a fix. `--text` shows them all in one block, to answer in one message.

- **Inject** (a research) asks whether the research ends there or continues as the same agent: inject it into the main context, as is or summarized, then close it or keep it; plan next, implement next, modify, close, or later.
- **Validate** ends with the plan: implement it (the same agent is promoted to implement, gets a worktree, and goes on with your answers), modify it, close it (the plan stays in the report), or later. To read the whole plan first, run `rucher report <name>` in a terminal: it prints Understanding and Plan, then each question with its recommendation and your answer; `--edit` opens the report in `$EDITOR`.
- **Apply** first asks whether to apply now or to spawn a review of the agent first, which leaves it waiting on the review (`→ <review>`) until the review is triaged or dropped, then back to apply. While that review is open, Apply is not offered: drop the review, or wait for its triage. A review blocked by its environment still holds its target until it is resumed or dropped. Applying puts the diff in the main repo uncommitted, runs the checks, and moves the agent to 🧪 test. Once you have tested, `/rucher:next` on it asks to commit with the report's message; it closes with the commit. It warns first when a review of the agent is not triaged yet: that warning is for a review sent back to its target, or one whose open findings are all deferred, which do not hold the target. An agent whose [`deliver`](#how-far-the-code-goes-deliver) is not today's apply on main gets its own steps instead: keep, commit right after the checks, or commit on its branch and open a PR.
- **Triage** asks about each finding: fix, ignore (with a reason), or later, which defers it: the review stays open and asks it again the next time you handle it, and a review with only deferred findings waits last. A fix goes back to the implement agent while it is not applied, to the main agent, or to a new implement, plan or research agent (the review's `then`), which starts from a brief Carnet builds from the findings; findings can share one new agent. Findings sent back resume the implement agent, which fixes them and finishes again.

To talk a finding or a question over instead, pick "Chat about this" in the question dialog, or say so in your own words: the main agent marks it under discussion (💬), gives its view, and stops asking until you settle it, over as many messages as you need. Carnet keeps the item open, and each of your messages reminds the main agent of it, so once you settle it the triage or the questions resume where they stopped.

## Chaining agents

A kind's `then` says what can follow its agent. Each follow-up is a gesture of yours: read, validate, triage or apply.

In a session run in a terminal, the main agent chains the steps in plain language, from the discussion or the plan: "plan it, implement it, then have it reviewed until it is clean". The usual path:

1. A plan agent: answer its questions, validate, and it is promoted to implement.
2. The implement agent finishes: spawn a review of it before applying.
3. Triage the review: the findings sent back resume the implement agent, which fixes them.
4. Have it reviewed again, by a new reviewer. After the number of rounds you gave (3 unless said), route the findings still open to **Promote to implement**: the reviewer fixes them in the implementer's worktree.
5. Apply.

A research is worth launching on its own before the plan when it brings something: once injected, a forked plan gets its report with the discussion.

In the app, a [preset](presets.md) saves how to start such a path, and a plan's [steps](server/jobs.md#job-steps) fix it before you approve them. A plan step, a launch and a launch proposal say the [load](server/limits.md#levels) of an agent as `load`: `light`, `medium`, `heavy` or `very heavy`.

### Steps fixed at launch

A launch can fix the steps after its kind: `agent_start` (a server main's `agent_create` and `launch_propose`), and `agent.create` or `launch.suggest` for a client, take `then`, each step `{kind, via, loop?, mode?, run?}`.

- `via`: `promote` (the same agent) or `spawn` (a new one).
- `loop`: `{ rounds?, exhausted? }`, a step that sends its work back to the one before (see [Loops](#loops)).
- `run`: the step's harness, model and effort, the launch level of the [configuration](config.md#resolution).
- `mode`: `fork` or `cold`. A step's fork is always a fork of the main, never of the agent before. On a `promote` step, `cold` starts a new cold agent in the old one's place.

The chain is checked at launch: every kind exists; `via: promote` needs `promote <kind>` in the `then` of the kind before, with no other harness or model and no `mode: fork`; `loop` goes on a `spawn` step, whose kind has `resume source` in its `then`, and `exhausted` among them too, other than `resume source`. It is written as the steps of the agent's job, named after its first kinds (`implement-review`, then `-plus<n>` past two) and shown by its job (`Job 3: step 1/2`).

- Once you have made a step's gesture, `/rucher:next` leads with the chain's next step, marked Recommended. The kind's other `then` steps wait behind **More options (e)**, and a promotion among them takes the agent out of the chain.
- A spawned step is taken by the launch of its kind in that job (`agent_start` with `job` and `kind`): Carnet sets the target and attaches the deliverable of the step before. A step after a loop waits while a round of it is out: naming the job is refused, and a launch that only follows one of its agents, or carries findings, takes no step.
- A review of `main` takes a step only once the agent before is closed, or when that agent wrote nothing and the step has no loop.
- A step whose agent is dropped before handing in, or with work never applied, is `skipped`, with the steps that need it, and so is every step left when the session is archived. A job with a step left stays open.

### Loops

A loop, on a chain or on a plan's steps, goes back and forth between two agents: the implementer keeps its context, the reviewer knows what it asked. Any pair of steps can loop; the step that loops (the looper) takes the agent before it as its target.

- **A round** is one send-back from the looper to its target. A review sends findings back, decided `sent`. Any other kind sends its deliverable (its "For the main", its plan, its answers, and the report's path) with `agent_step sent_back` (a server client's `agent.next` with a `send-back` option), plus what the supervisor adds as `note`; the target is moved back to work with that message. The looper stays open, waiting on its target, and the round is counted (`rounds`, default `autonomy.budget.reviewRounds`). For a kind with no findings, the next step leads the options, unless the agent recommends `resume source` at `agent_done`. Once `rounds` are spent, send back no longer shows.
- **Both agents are held** while the loop runs. While the target reworks, promoting the looper, launching an agent on it and applying it are refused; a message to it goes through. The target is held from the looper's start to the end of the loop: only its own work in progress, Back to the looper, Close, Later and Modify are offered, and apply, promotion and new agents targeting it are refused with `TARGET_HELD`. The hold ends when the loop ends, when the looper closes, or when all the looper's findings are deferred.
- **Once the target has finished,** its next step is **Back to the looper**, resumed to check what changed. If the target is closed instead (committed or dropped), the looper stops waiting and offers **Back** itself.
- **Findings already sent** are not offered again as the recommended step, on a review in a loop or not: **Check again** resumes it on the rework, once the target has handed in (while the target works, **Later, after** it comes first). **Close** comes first once the reviewer handed in after the target did, or when no finding was sent.
- **With `exhausted: promote implement`,** once `rounds` are spent, the findings still open come to triage with **Promote to implement** first: the reviewer keeps the ones to fix, then `agent_promote` continues it, or a new agent in an interactive session when it ran cold, in the implementer's worktree. The implementer is dropped. A loop that ends clean never takes `exhausted`.
- **The loop ends** when a triage sends nothing back, or when you pick the next step instead of sending a round back. The next step's brief then gets the findings still open.

### Former workflows

Workflows are gone since 0.8.0. Their files (`workflows/*.md` in your config or a workspace's definition) and the `workflows` config key are no longer read: they are left as they are, and `rucher config check` lists them.

| You used                        | Use now                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `/rucher:start <workflow>`      | `/rucher:start <kind>` with its first kind, and chain the rest; in the app, a preset           |
| `--from <kind>`                 | start that kind                                                                                |
| the `feature` workflow          | the [`feature` preset](presets.md#built-in)                                                    |
| `bugfix`, `plan-implement`      | a plan, then chain from it                                                                     |
| a workflow file of your own     | a preset, its steps said in its text                                                           |
| `then`, `loop`, `run` of a step | a plan's [steps](server/jobs.md#job-steps), or [steps fixed at launch](#steps-fixed-at-launch) |
| `rucher workflows`              | `rucher presets`                                                                               |

A workflow file such as this one:

```markdown
---
name: feature-mix
steps:
  - kind: plan
  - kind: implement
    via: spawn
    run: claude-code/sonnet
  - kind: review
    via: spawn
    loop: { back: resume source, rounds: 3, exhausted: promote implement }
---
```

becomes `~/.config/rucher/presets/feature-mix.md`, launched in the app with `/feature-mix <mission>`:

```markdown
---
name: feature-mix
kind: plan
---

How to work from the plan on:

- implement: a new agent, Claude Code, sonnet;
- review: in a loop with the implement, 3 rounds at most; when findings are still open after 3 rounds sent back, the reviewer is promoted to implement and finishes the fixes.
```

## Plan versions

A plan is the report's `Understanding` and `Plan` sections, kept in Carnet as numbered versions. An agent that hands in a plan saves one, unless the plan did not change since its own last one, so an edit made on it is never covered by the same text.

In a session the server runs, the supervisor (`plan.save`) and the session (`plan_save`) save their own versions, each naming the version it was edited from: a newer one answers `PLAN_CHANGED` and nothing is written. An agent takes no edit while a turn of it runs or a message is on its way to it (`INVALID_STATUS`), whatever its status. When the agent goes on (modify, resume, promotion, findings or a loop's work sent back, a message), the changes since its own last version go ahead of that message, until it has read them. A `/` command and a thread message go without them; if the agent then hands in a changed plan, `agent_done` hands nothing in, answers with the changes and asks it to call again with them. The same plan is refused again; a changed one is accepted, so an agent that already took the changes in, or leaves one out, says so in the plan.

In a server session a plan with a [`steps` block](server/jobs.md#job-steps) is approved by its own gesture, **Approve the N steps**, which writes them to the job and starts nothing. A plan of several steps that has no block, or a faulty one, is [split](server/jobs.md#job-steps) by its agent first; giving the whole plan to one agent is never the recommended choice. Starting work on a plan also approves it, without writing any step: a promotion to, or a launch of, an agent with a worktree that is given the plan or targets its author. An agent that only reads it (a research, a review, a free agent without a worktree) approves nothing. A plan whose [`steps` block](server/jobs.md#job-steps) has an error is not approved: that launch or promotion is refused with each error, its line and what to write. `agent_done` and `plan_save` give the same list, and keep the plan; `agent_done` counts the lines in the report handed in, unless the saved plan is no longer the report's. The approved version takes no edit (`PLAN_FROZEN`), except when its steps are in the job, where a new version [amends them](server/jobs.md#job-steps); a redo by its agent is a new version, open to edits until approved in turn. A plan agent promoted to write code, or the new agent that takes over from it, gets the plan as its work: its own mission, with the limits of a plan, is left out. A cold agent's brief holds the approved version with the answers to the plan's questions, not the report file; a review of a plan still being written holds the latest one.

Before a plan is approved, the harness, model and effort of a step can also be changed from its graph, which writes them into the text as a new version ([server](server/jobs.md#job-steps)). Once approved, the same graph follows the job, step by step ([server](server/jobs.md#job-steps)).

The latest version is the plan `agent_inject`, the report summary and the waiting item read. `plan.show` takes a `version` to read an older one, such as an edit a later hand-in dropped.

A plan handed in before versions were kept is read from its report.

## Agents waiting on other agents

When an agent can't go on until another one is done, the main agent marks it `blocked_on` that agent. It leaves "Waiting on you", its line saying `→ <agent>`, and goes back once that agent closes. It can only wait on an open agent of the same session, never on itself, and never in a cycle.

## Reports

Each agent writes its report in its scratchpad, and `agent_done` copies it to `<run directory>/reports/<name>-<id>.md`, outside the repos and never committed; the id keeps a reused name from overwriting an earlier report. Questions and findings go through `agent_done`, and Carnet adds them to the report, as it adds your answers and decisions later. A promoted agent's previous report is kept beside it as `<name>-<id>.<kind>.md`, after the kind it had, like `<name>-<id>.plan.md`. Every report ends with a `## Learnings` section, the candidate learnings the main agent sorts (see [memory.md](memory.md)).

## Notes

A read-only agent of a workspace (plan, research, review, free by default, custom kinds alike) also keeps working notes, in `<run directory>/notes/<name>-<id>.md`, named in the `## Notes` section of its brief. They hold what would be lost to a compaction: findings, decisions, rejected options, open questions and what is left to do. It is the one file, besides its report, that the guard lets such an agent write, and no agent may write another's. An isolated agent is told of none, but one promoted in place keeps the notes it had.

When Claude Code compacts an agent's conversation by itself, or a manual `/compact` is asked without a focus, the summary is asked to keep what that agent's type needs (`compactionBrief`). A focus already given is left as it is. After a compaction, manual or automatic, an agent is told what to reread before it goes on: a read-only agent its notes, or to start them when it has none yet (and its brief too once promoted, or its brief alone when it has no usable notes path); an isolated agent its brief and its diff, plus its notes when it kept some. In a terminal session the plugin's `SessionStart` hook says it inside the subagent, and never gives it the main's digest; a helper subagent, one with no agent row and a closed agent get nothing. On the [Rucher server](server/sessions.md#server-sessions) the server says it in the agent's own conversation. A harness that gives no session state of its own gets, once after any compaction, the agent's mission, its type's compaction brief and that reminder, ahead of its next message or with its next tool result if that comes first.

On the server, an agent that starts as a fork above the soft threshold (`context.compactAbove` in [config.md](config.md)) is compacted before its first message, with its mission (cut past 2000 characters) and its type's brief as the focus. It had done nothing yet, so this compaction is not counted and it is not told to reread anything; cut before it works on its brief (a stop, a dead process, a server restart), it starts again with it, as a new fork or cold when the main has no conversation to fork. A cold agent is never compacted at its start.

After its start, an agent above that threshold is compacted just before the message that starts its next piece of work, and only then: an implement that gets a review or verify round back, a review at each new round and when it is promoted to implement in place (with the review brief), and an orchestrator woken for its next judgement. A plan, a research, a verify, a promoted plan, and a message that joins a turn already under way are left as they are. The compaction uses the type's brief, or none when the harness takes no focus. A failed or refused compaction is logged and the message is still read.

Each other compaction of an agent is recorded once, as a `compacted` event, which `rucher log` leaves out. The server records it as it happens. In a terminal session the plugin's hooks read it from the subagent's transcript, after its next tool call or, at the latest, when it stops.

Once an agent has been compacted, the count shows as `compacted once` or `compacted 3 times` where you read or decide: in the `agent_report` summary, on the first line `rucher report <name>` prints, and in the app on the agent's row and in its report. A compacted agent may have lost details, so its report deserves a closer look. Nothing shows at zero, and no action, option or order depends on it.

On the server, an agent whose context passes 80 % of its compaction threshold is told, with the result of a tool call, to bring its notes up to date and go on. It is told once, and again only after a compaction; no message is sent and no turn opened. The server answers from the last context it read and reads it again behind the call, at most every 30 seconds, so the text comes a tool call or more after the threshold. An isolated agent is told nothing, but the warning is recorded for it too, as a `context_warned` event, which `rucher log` leaves out. Nothing is said or recorded while auto-compaction is off, or once the agent has handed in.

In a terminal session the plugin's `PostToolUse` hook gives the same warning inside the subagent, but hooks are not told the compaction threshold, so it goes by an estimate: the smallest of the model's window and the configured one (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`, else what the settings of the run directory or of the user save, else 400k), less 33k. The warning fires past 80 % of that estimate, which is never shown as a measure: it can make the warning early, late or absent. In the settings, the highest file that sets a window decides; within it, the one saved for the subagent's model (`modelSettings.<model>.autoCompactWindow`, as `/autocompact` writes it) comes before the top-level `autoCompactWindow`. The model is read from the transcript, and its dated, `[1m]` and provider ids match the entry under its plain name; an id that names no Claude model matches none. The `--autocompact` flag, managed settings and a subagent's own window are not looked at. The hook reads the context from the latest entries of the subagent's transcript. It says nothing when its input has no model window (Claude Code before 2.1.345) or when auto-compaction is off (`autoCompactEnabled`, `DISABLE_AUTO_COMPACT`, `DISABLE_COMPACT`).

While a warned agent runs and has not been compacted since, you are told too, as `Context nearly full: the scope may be too wide, consider splitting it`: in the app the context on the agent's row turns amber, with that line as its tooltip and accessible label, and `rucher status` adds it, muted, to the end of the agent's line. It is a hint only: it never joins what waits on you and sends no notification.

## The guard

A `PreToolUse` hook enforces each agent's `access`, read from the definition kept on it, on its own tool calls. With a list of accesses, the first applies, and `isolated` when the agent started with a worktree:

| Access                             | Edit, Write, NotebookEdit                                                                        | Bash                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| read-only (research, plan, review) | only its own notes file and Claude Code's per-user temporary folder, where scratchpads live      | refused on `git commit`, `git push` and `git stash`                          |
| read-only with a sandbox           | also in its sandbox                                                                              | `git commit` and `git stash` pass in the sandbox only; `git push` is refused |
| isolated (implement)               | only in its worktree and the temporary folder; a cold one with no row, only the temporary folder | refused on `git commit`, `git push` and `git stash`                          |
| the main agent, an unknown agent   | untouched                                                                                        | untouched                                                                    |

A session of the [Rucher server](server/sessions.md#server-sessions) runs its main in process, with no hook: the server checks each tool call itself, deny only, and asks nothing: Claude Code's permission mode does. Edit, Write and NotebookEdit outside the workspace (its run directory and its repos) and outside the temporary folder are refused for an agent (`write-outside-roots`), and so is a write into the worktree, sandbox, report or notes of another open agent of any session (`write-other-agent`, for the main too; [exceptions](server/sessions.md#server-sessions)). On a host with the OS sandbox, the agent's Bash can only write in its roots, and the guard no longer reads shell redirects and `tee`; without it, a Bash command whose output redirect (`>`, `>>`, `&>`) or `tee` writes outside, or whose target can't be known before the shell runs, like `> "$OUT"`, is refused. Other shell writes are not read: Claude Code asks first, unless a permission rule allows the command, and the server passes the question to its clients.

An isolated agent that has a row and no worktree writes in the main repo. A cold implement with no Carnet row may write only in the temporary folder. An agent whose kept definition cannot be read gets no write. When the workspace named by `RUCHER_WS` or `--ws` cannot be opened, a fork with no row is denied Edit, Write, NotebookEdit and Bash. Another agent type is untouched. If that also left the session unrecorded, the main agent's `EnterPlanMode` and built-in `Plan` launch are denied. A cold type (`rucher:<kind>`) with no row is judged by that built-in kind's access.

The guard checks only what it can check exactly: file paths and git publishing. It reads the Bash command just enough to find real `git` calls and the folder each one runs in, after its `cd`, `-C`, `--git-dir` or `GIT_DIR`, and one level into `bash -c`, `eval` and `xargs`. Text in quotes, comments and heredocs is not a call, and `git stash list` and `show` pass. A sandboxed commit whose folder can't be known, like after `cd -` or `cd $DIR`, is refused. Any other shell write is the contract's job: the agent's prompt forbids it, since no pattern catches every way a command can write.

A **sandbox** is a folder Carnet creates empty under `<run directory>/sandboxes/` when a read-only agent (research, plan, review) starts with `--sandbox <name>`, for work that needs to install or run something, like a spike. Carnet removes it when the agent closes, by drop, commit, a promotion to an isolated kind, or a session drop, so the report lists only what the agent left outside it. On the [Rucher server](server/agents.md), `agent_create` takes `sandbox: true` and Carnet names the folder after the agent, `sandboxes/<name>`, with a number added when that one exists. It is never given unasked: it becomes the agent's working directory, and closing the agent erases the path that leads to its conversation.

A read-only agent's brief says where it may write, under `## Where you may write`, and the guard's refusal names the same places: its report, its notes and its sandbox, or without a sandbox a folder of its own in the temporary folder, `<per-user temporary folder>/<name>-<id>` (followed by a short hash of the data folder when it is not your usual one, so that a copy of your data never shares, nor removes, a folder of the original), which it creates if needed and deletes before it finishes. For a session of the server that folder is made at the agent's start and added to Claude Code's directories, so file writes there ask for no permission; it is removed when the agent's runner closes if empty, else by the server, with what it holds, when the agent is closed, and the agent is told it need not delete it. A link standing for the folder or its parent is left alone. When `agent_create` starts such an agent and its task or mission names a file outside the workspace, the answer says that a write there will be refused.

**Launches by the main agent** go through the same hook:

- `Agent` with the built-in `Plan` subagent type is denied in a Rucher session, with a pointer to `/rucher:start plan`.
- `EnterPlanMode` is denied while an agent whose kind produces a plan is registered and its fork not launched yet. Plan mode you toggle yourself is not a tool call and is never touched.
- An `Agent` call whose description (or `You are agent` line) names a registered agent that has no subagent yet must use the subagent type of the mode it started in: `fork`, or the cold agent of the built-in kind its kind extends (`rucher:review` for a `security-review`). A mode left open at start takes either. When it passes, the next fork or Rucher cold agent pairs with that agent exactly; a helper subagent (Explore, general-purpose…) pairs only with an agent it names.
