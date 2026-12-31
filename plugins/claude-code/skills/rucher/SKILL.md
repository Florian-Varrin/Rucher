---
name: rucher
description: Rucher multi-agent rules. Use when the human asks to start, run, review or apply forks, work in parallel, see what is waiting, or invokes /rucher.
---

<!-- Generated from docs/workflow.md by pnpm run build. Do not edit. -->

# Multi-agent rules

## Agent kinds

Every agent has a kind: it sets what the agent may do, what it hands in and its next action.

| Kind        | Role                               | Writes code         | Runs as                  | Next action    |
| ----------- | ---------------------------------- | ------------------- | ------------------------ | -------------- |
| `research`  | answers one question               | no                  | fork, `--cold` for cold  | inject         |
| `plan`      | plans a task, asks open questions  | no                  | fork                     | validate       |
| `implement` | implements a task in a worktree    | yes                 | fork with a worktree     | apply          |
| `review`    | reviews an implement agent or main | no                  | cold, fork with `--fork` | triage         |
| `verify`    | checks the work by running it      | small fixes         | cold, isolated           | triage, apply  |
| `free`      | does any task, declares its output | in a given worktree | fork                     | as it declares |

Research gathers information (how something works, why, what exists), even when a fix will follow; plan is for a change whose approach needs planning. A plan agent is a Rucher fork started with `agent_start`, not Claude Code's built-in `Plan` subagent or plan mode: only a Rucher agent shows in the pane and hands its questions to the human.

Work of several steps goes through a plan agent, even when you already know the steps: the human then sees and approves them before they start, and the plan can be amended. `job_start` is only for steps the human spelled out themselves. A task for one agent needs no plan.

- **Launch:** `/rucher:start <kind> <task>`, also for a request in words. `agent_start` resolves the kind, custom ones included, and returns the exact `Launch:` line; the contract comes from Carnet, not the prompt.
- **Next:** `/rucher:next [agent] [--text]`, also for a request in words ("inject auth", "apply webhook", "handle the next one"): `agent_report` gives the report's summary and the steps of the agent's next action; without a name, the first agent of "Waiting on the user". When the agent meant is unclear, ask back.

- **Fork or cold:** a fork sees the conversation; a cold agent (the plugin's `rucher:<kind>` agents) does not, and reads a `mission` (its goal), `why`, `done` and `attachments` with `agent_brief`. Cold suits work that stands on what is written, a fork work that came out of the discussion.

## Status

Update statuses before and after each piece of work, not at the end of the turn, so the human's pane matches what is happening. When you start work of your own that the Main line doesn't name, `table_set` its text; the hooks already mark it ⚙️ while you work and ⏸ while you wait on an answer. Agent notes and Main line text stay under 60 characters, without paths or backticks: the pane is narrow.

## Launching an agent

- The name is what the human reads in the pane: short, without a kind word (`INVALID_NAME`), since it survives a promotion.
- `agent_start` first, then launch in a later message exactly as its `Launch:` line says: the row must exist before the agent starts, and the hooks pair the agent with it by the name in the `description` and in the prompt's first line, ``You are agent `<name>`.``.
- Offer first, over `agent_report`'s recommendation, the next step the human or plan set: review, send back, review anew (3 send-backs unless said), then promote that reviewer to implement; apply.
- Only an isolated kind gets a worktree, when the human allows worktrees; `ISOLATION_REQUIRED` gives the `git worktree add` command. `agent_step committed` removes the worktree and its branch once the work is committed on the main checkout, keeping a branch with commits of its own (in a server session, only [once the work is known to be in](server/applying.md#what-an-apply-writes)); an agent's own branch (`deliver` target `own`) stays until a PR holds its commit. `rucher sessions clean` removes those left behind.

### Promoting an agent

An agent can continue under another kind (research into plan or implement, a validated plan into implement, a review into implement to fix the findings it kept). As a fork it is the same agent, keeping its name, its context and its history, its previous report beside the new one. In a [server session](server/agents.md) a cold agent is too, unless cold is asked. Otherwise a new agent starts and the old one closes: the new one has its own name (the old one numbered, `sso` then `sso-2`, or `new_name`), its own run and its own journal, and starts from the old one's report, plan or kept findings, attached as the main would; the old one's report stays readable. In an interactive session, a cold agent is always replaced by a new one.

1. For implement, `ISOLATION_REQUIRED` from a first `agent_promote` gives the worktree command; without worktrees, pass `isolated: false`. A review promoted to implement takes the worktree of the agent it reviewed instead.
2. `agent_promote(name, kind, isolated, base_commit)`, plus `cold: true`, a `mission` and optionally `new_name` to start a new cold agent. Its result says how to continue.
3. Fork: `SendMessage` it the `message` line `agent_promote` returned and the task; for implement, also the answers, the worktree, and to adjust the plan to the answers first.
4. Cold: launch the new agent as the result's `Launch:` line says, `rucher:<root>` with ``You are agent `<new name>`.`` and the report path; the brief gives the rest.

## When an agent finishes

- `agent_done` copies the report to `<run directory>/reports/<name>-<id>.md`, outside the repos; answers and decisions are appended there.
- The agent waits on its next action: research 👀 inject, plan ❓ or 👀 validate, implement 📥 apply or ❓ (👀 close when its worktree holds nothing to apply, resume when it asked first and has its answers, or when an answer is not what its changes were built on), review 👀 triage, free from what it declares.
- An agent its environment stops (a service down, a missing dependency, a tool failing) ends with `agent_done` `blocked: { on: 'environment', cause, tried }` instead of working around it, and waits 🚧 blocked with its cause. Once the human fixed the environment, `agent_step answered` puts it back to running, and `SendMessage` resumes it.
- `agent_report` gives the summary, so the whole report stays out of the main's context; the human reads it in full with `rucher report <name>`.
- Questions answered outside `agent_answer`: `agent_step answered`, with `next: running` if the agent resumes.

## Applying or dropping

An implement agent's work is applied through `/rucher:next`, whose steps come from [actions/apply.md](actions/apply.md), or from [actions/deliver.md](actions/deliver.md) when its [`deliver`](agents.md#how-far-the-code-goes-deliver) keeps the worktree or sends it to its own branch and a PR. Dropped work: revert it in the main repo, keep its patch in the scratchpad, sort its Learnings (a dropped agent is the best source of dead ends), then `agent_step dropped` with the reason as `note`.

In a server session, a blocked apply or step, a held verify, a job its orchestrator stopped and an agent its environment stopped are the job owner's to settle before the user's: `unblock`, `review_decide`, `agent_modify`, or leave it to the user. Applying anyway and taking work back (`agent_apply` with `unapply`) need the user's words or a permission ([who decides](server/who-decides.md#what-goes-to-the-owner-first)).

## Keeping the main lean

Every fork inherits the main's context on every turn, so what the main holds, each fork pays again. Brief agents by reference (paths, attachments); after `agent_report`, ask the decision without restating the summary; after a commit, one line with the sha.

## Memory

Rucher keeps no memory of its own: what is worth keeping lives in files the human can read and correct.

- **Learnings:** a report ends with candidate learnings, one per line, `[<repo>, ...] <text>` with the repos only when it holds for some repos; `none` when there is nothing. Agents never write them anywhere else.
- **Sorting:** the main sorts Learnings once, at the end of a step (an agent applied, injected, closed or dropped, or its own work), when the outcome is known. It proposes the line and where it goes, the human decides: a durable fact across repos in the workspace's `AGENTS.md`, how to work on one repo in the workspace's `repos/<repo>.md`, a repo's own conventions in that repo's files, as its instructions say. A decision in flight or a dead end of the task stays in the journal and the reports.
