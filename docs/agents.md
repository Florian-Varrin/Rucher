# Agents and kinds

The main agent of a session hands work to agents: forks that see the conversation, or cold agents that don't. Every agent has a kind, which sets what it may do, the shape of its report, and the next action you trigger once it is done. The rules the main agent follows are in [workflow.md](workflow.md); each kind's full contract is in [kinds/](kinds/).

## The four kinds

| Kind        | Tag    | Role                                                    | Writes code | Runs as                     | Waits on you as            | Next action                                                                    |
| ----------- | ------ | ------------------------------------------------------- | ----------- | --------------------------- | -------------------------- | ------------------------------------------------------------------------------ |
| `research`  | `[rs]` | answers one question from the code, the docs or the web | no          | fork, or cold with `--cold` | 👀                         | inject: its "For the main" summary enters the main agent's context             |
| `plan`      | `[pl]` | plans a task and asks its open questions                | no          | fork, or cold with `--cold` | ❓ with questions, else 👀 | validate: answer the questions, then implement, modify, close or keep the plan |
| `implement` | `[im]` | implements a task in its own worktree                   | yes         | fork, or cold with `--cold` | 📥, or ❓ with questions   | apply: the worktree's diff lands in the main repo, then test and commit        |
| `review`    | `[rv]` | reviews an implement agent's diff, or the main repo     | no          | cold, or fork with `--fork` | 👀                         | triage: fix each finding (sent back, in main or by a new agent), or ignore it  |

Every agent is started with its kind. Gathering information (how something works, why it behaves so, what exists) goes to research, even when a fix is likely afterwards. Plan is for a change whose approach must be planned. A plan agent is always a Rucher agent, fork or cold, never Claude Code's built-in `Plan` subagent or plan mode.

## Kind definitions

Each kind is a markdown file whose YAML frontmatter says what it does and whose body is its contract, the prompt the agent works under. The built-in kinds come from [kinds/](kinds/):

```markdown
---
name: security-review
extends: review # optional: every field not set here comes from it
abbr: sr # tag in the status pane, [sr]
mode: cold # fork | cold: the default, changed at launch
access: read-only # read-only | worktree, or a list whose first value is the default
target: required # required | none (default): works on another agent or main[:<range>]
produces: [findings] # a fixed list, { declared: [report, plan] } or { declared: all }
supervisor: [triage] # gestures awaited, in order: read, question, plan, apply, triage
then: [resume source, inject, none] # next steps, the first is the default
---

You review the worktree for security: injections, secrets, authorization…
```

`then` takes `inject`, `resume source`, `apply`, `promote <kind>`, `spawn <kind> [with accepted]`, `waves` and `none`. A kind with a declared deliverable may leave out `supervisor` and `then`: they follow what the agent declares. An empty body keeps the contract of the kind it extends.

Kinds load in layers, each replacing a same name below it: the built-in ones, yours in `~/.config/rucher/kinds/*.md`, then the workspace's in `kinds/*.md` of its definition. `extends` inherits field by field; a list is replaced whole. A definition that fails its checks is ignored and reported, and its name falls back to the valid definition below it, so a broken override of `review` leaves the built-in review in place. The checks (`rucher kinds check`):

- every field is known and valid, and `abbr`, `mode`, `access` and `produces` are set; `supervisor` and `then` too for a fixed deliverable;
- `produces: [worktree]` needs `access: worktree` only, and a declared worktree needs `worktree` in `access`;
- `then: apply` needs a worktree among the deliverables, `waves` a plan, `resume source` needs `target: required`;
- each `supervisor` gesture needs its deliverable: `read` a report, `question` questions, `plan` a plan, `apply` a worktree, `triage` findings;
- `promote` and `spawn` name a kind that exists, a kind never promotes to itself, and spawns never loop through kinds that wait for no gesture;
- a kind never extends one whose deliverable is `{ declared: all }`;
- a kind whose `extends` chain ends at a built-in runs as that built-in's cold agent, so its `access` never goes beyond that built-in's, and a kind with `mode: cold` needs such a built-in.

When an agent starts, Carnet keeps the resolved definition of its kind on it, and again at each promotion: editing a kind later never changes an agent already launched. `agent_start` and `agent_promote` take any registered kind. What an agent may write, how it launches, its target, its sandbox and the kinds it is promoted to follow that definition: `access`, `mode`, `target`, `produces` and the `promote` steps of `then`. Its tag in the status pane and the journal is that definition's `abbr`, and no agent name may hold the name or `abbr` of any registered kind. A kind with no built-in in its `extends` chain has no cold agent, so it runs as a fork only. Statuses, next actions and the contract an agent receives still follow the built-in kind it extends.

## Launch

You launch agents; the main agent never does on its own. In Claude Code:

| Command                                                         | Launches                                                                                                                                                     |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/rucher:start:research <question> [--cold] [--sandbox <name>]` | a research fork, or the cold `research` agent with `--cold` (Sonnet, web tools); `--sandbox` gives it a throwaway folder to build and run things in          |
| `/rucher:start:plan <task> [--cold] [--sandbox <name>]`         | a plan fork, or the cold `plan` agent with `--cold`; a throwaway folder on `--sandbox`                                                                       |
| `/rucher:start:implement <task> [--cold]`                       | an implement fork, or the cold `implement` agent with `--cold`, in a git worktree when you allow worktrees                                                   |
| `/rucher:start:review <agent \| main[:<range>]>`                | the cold `review` agent (the session's model) on an implement agent waiting to be applied, on the uncommitted changes of the main repo, or on a commit range |

Asking in words ("start a research on …") works the same way. Each launch registers the agent in Carnet first, always with its kind (Carnet refuses a start without one, and a worktree on any kind but implement), then starts it with its kind's contract in its prompt.

A **fork** inherits the conversation, so it knows what was decided. A **cold agent** sees nothing of it: it starts from a mission the main writes and what the main attaches by reference, which it reads with `agent_brief` ([briefs and references](references.md)), so its view isn't shaped by the author's reasoning. That's why a review is cold by default. A fork also costs more: it starts at the size of the main conversation and reads it again on every turn, where a cold agent starts small. `rucher log` shows each agent's token use when it finishes, so the two can be compared. A cold plan or implement agent suits a task that is written down (a validated plan, findings, a spec); when you promote an agent that ran cold, it continues cold, briefed with its kept report.

## Reports and next actions

When an agent is done it waits in "Waiting on you" with its next action (see [the status pane](status-pane.md)). The main agent only says `<name> finished, report ready`, and does nothing with the report until you ask:

```text
/rucher:next [agent] [--text]
```

or in words: "auth report", "inject auth", "validate cache", "ask me the questions of cache in text", "apply webhook", "triage the review of webhook", "handle the next one". `/rucher:next` shows a short summary of the report, built by Carnet from the sections the kind's contract requires, then runs the action of the agent's kind right away; only a research asks first, since it can end or continue. Without a name it takes the first agent of "Waiting on you", the one the status line shows after `next:`. Questions and findings come one at a time by default, through Claude Code's question dialog; a review's findings come in two passes, first what to do with each, then how to fix the ones chosen for a fix. `--text` shows them all in one block, to answer in one message.

- **Inject** first asks whether the research ends there or continues as the same agent: inject it into the main context (it closes), plan next, implement next, or later.
- **Validate** ends with the plan: implement it (the same agent is promoted to implement, gets a worktree, and goes on with your answers), modify it, close it (the plan stays in the report), or later. To read the whole plan first, run `rucher report <name>` in a terminal: it prints Understanding and Plan, then each question with its recommendation and your answer; `--edit` opens the report in `$EDITOR`.
- **Apply** puts the diff in the main repo uncommitted, runs the checks, and moves the agent to 🧪 test. Once you have tested, `/rucher:next` on it asks to commit with the report's message; it closes with the commit. It warns first when a review of the agent is not triaged yet.
- **Triage** asks about each finding: fix, ignore (with a reason), discuss, or later, which defers it: the review stays open and asks it again the next time you handle it, and a review with only deferred findings waits last. A fix goes back to the implement agent while it is not applied, to the main agent, or to a new implement, plan or research agent, which starts from a brief Carnet builds from the findings; findings can share one new agent. Findings sent back resume the implement agent, which fixes them and finishes again.

## Agents waiting on other agents

When an agent can't go on until another one is done, the main agent marks it `blocked_on` that agent. It leaves "Waiting on you" or "Running" for "Waiting on agents" (`→ <agent>`) and goes back once that agent closes. It can only wait on an open agent of the same session, never on itself, and never in a cycle.

## Reports

Each agent writes its report in its scratchpad, and `agent_done` copies it to `<run directory>/reports/<name>-<id>.md`, outside the repos and never committed; the id keeps a reused name from overwriting an earlier report. Questions and findings go through `agent_done`, and Carnet adds them to the report, as it adds your answers and decisions later. A promoted agent's previous report is kept beside it as `<name>-<id>.research.md` or `<name>-<id>.plan.md`. Every report ends with a `## Learnings` section, the candidate notes the main agent sorts (see [memory.md](memory.md)).

## The guard

A `PreToolUse` hook enforces each agent's `access`, read from the definition kept on it, on its own tool calls. With a list of accesses, the first applies, and `worktree` when the agent started with a worktree:

| Access                             | Edit, Write, NotebookEdit                                                                        | Bash                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| read-only (research, plan, review) | only under Claude Code's per-user temporary folder, where scratchpads live                       | refused on `git commit`, `git push` and `git stash`                          |
| read-only with a sandbox           | also in its sandbox                                                                              | `git commit` and `git stash` pass in the sandbox only; `git push` is refused |
| worktree (implement)               | only in its worktree and the temporary folder; a cold one with no row, only the temporary folder | refused on `git commit`, `git push` and `git stash`                          |
| the main agent, an unknown agent   | untouched                                                                                        | untouched                                                                    |

A worktree agent that has a row and no worktree writes in the main repo. A cold implement with no Carnet row may write only in the temporary folder. An agent whose kept definition cannot be read gets no write. When the workspace named by `RUCHER_WS` or `--ws` cannot be opened, a fork with no row is denied Edit, Write, NotebookEdit and Bash. Another agent type is untouched. If that also left the session unrecorded, the main agent's `EnterPlanMode` and built-in `Plan` launch are denied. A cold type (`rucher:<kind>`) with no row is judged by that built-in kind's access.

The guard checks only what it can check exactly: file paths and git publishing. It reads the Bash command just enough to find real `git` calls and the folder each one runs in, after its `cd`, `-C`, `--git-dir` or `GIT_DIR`, and one level into `bash -c`, `eval` and `xargs`. Text in quotes, comments and heredocs is not a call, and `git stash list` and `show` pass. A sandboxed commit whose folder can't be known, like after `cd -` or `cd $DIR`, is refused. Any other shell write is the contract's job: the agent's prompt forbids it, since no pattern catches every way a command can write.

A **sandbox** is a folder Carnet creates empty under `<run directory>/sandboxes/` when a read-only agent (research, plan, review) starts with `--sandbox <name>`, for work that needs to install or run something, like a spike. Carnet removes it when the agent closes, by inject, drop, commit, a promotion to a worktree kind, or a session drop, so the report lists only what the agent left outside it.

**Launches by the main agent** go through the same hook:

- `Agent` with the built-in `Plan` subagent type is denied in a Rucher session, with a pointer to `/rucher:start:plan`.
- `EnterPlanMode` is denied while an agent whose kind produces a plan is registered and its fork not launched yet. Plan mode you toggle yourself is not a tool call and is never touched.
- An `Agent` call whose description (or `You are agent` line) names a registered agent that has no subagent yet must use the subagent type of the mode it started in: `fork`, or the cold agent of the built-in kind its kind extends (`rucher:review` for a `security-review`). A mode left open at start takes either. When it passes, the next fork or Rucher cold agent pairs with that agent exactly; a helper subagent (Explore, general-purpose…) pairs only with an agent it names.
