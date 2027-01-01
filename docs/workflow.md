# Multi-agent rules

<!-- skill:skip start -->

The rules of the game for a Claude Code session that drives sub-agents (forks) with Rucher. This file is the single source of truth: the Carnet server instructions and tool descriptions summarise it, and the plugin's `rucher` skill is generated from it (`pnpm run build`).
<!-- skill:skip end -->

<!-- skill:skip start -->

## Principles

- **Work can be parallel. Review stays sequential.** Forks work at the same time; the human handles their results one by one, in the order they choose.
- **Nothing prints unless asked.** A fork that finishes is announced in one line. Its report waits in a file.
- **The human keeps the hand.** Only the human launches agents, asks for their report and its next action, applies, tests and commits. Agents propose, they never push.
- **Data, not rewritten text.** Agent statuses, the Main line and the journal live in Carnet, written through tools. Nobody writes status files, nobody describes status updates in the chat. The human watches `rucher status --watch`.

The system prompt carries these as the [core rules](#core-rules), so the skill leaves them out.

<!-- skill:skip end -->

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

<!-- skill:skip start -->

- **Guard:** a `PreToolUse` hook denies what a kind forbids, where an exact check exists: Edit, Write and NotebookEdit outside the scratchpad (and a read-only agent's sandbox) or outside an isolated agent's worktree (a cold implement with no row: only the scratchpad), and a `git commit`, `push` or `stash` call from any fork (a real call, not text that mentions one), except commit and stash run inside a sandbox. Other shell writes are the contract's job, since no pattern catches them all. For the main agent, the same hook denies the built-in `Plan` subagent, plan mode while a plan agent waits for its fork, and an `Agent` call that names a registered agent with another kind's subagent type. When the workspace named by `RUCHER_WS` or `--ws` cannot be opened, a fork with no row is denied those tools; if the session was never recorded, `EnterPlanMode` and the built-in `Plan` launch are denied too.

<!-- skill:skip end -->

- **Fork or cold:** a fork sees the conversation; a cold agent (the plugin's `rucher:<kind>` agents) does not, and reads a `mission` (its goal), `why`, `done` and `attachments` with `agent_brief`. Cold suits work that stands on what is written, a fork work that came out of the discussion.

<!-- skill:skip start -->

## Roles and tools

| Who        | Calls                                  | When                                                                                                                              |
| ---------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Main agent | `agent_start`                          | right before launching an agent, with its kind                                                                                    |
| Main agent | `agent_step`                           | at each step of an agent's work: answered, applying, applied, tested, committed, pushed, pr, dropped                              |
| Main agent | next-action tools                      | when the human asks: `agent_inject`, `agent_questions` and `agent_answer`, `agent_promote`, `review_findings` and `review_decide` |
| Main agent | `table_set` / `table_clear`            | the Main line: what the main agent works on when no agent names it                                                                |
| Main agent | `agent_update` / `agent_drop`          | for moves `agent_step` does not cover, and `blocked_on` when an agent waits on another agent, never 💬 discussing for that        |
| Main agent | `queue_reorder`                        | to pin the handling order when the human asks                                                                                     |
| Main agent | `agent_list`                           | to recall where things stand, with each agent's kind and next action                                                              |
| Agent      | `agent_update` (`running`, short note) | at meaningful progress                                                                                                            |
| Agent      | `agent_brief`                          | first, when its prompt says so (every cold agent): its mission, the documents to read and what the main attached                  |
| Agent      | `spec_read`                            | to read one entry or section of an attached spec, or to search a word in it (`search`); not in the files                          |
| Agent      | `agent_done`                           | as its last tool action, with the report path, its questions or findings, then a one-line reply without results                   |

<!-- skill:skip end -->

## Status

Update statuses before and after each piece of work, not at the end of the turn, so the human's pane matches what is happening. When you start work of your own that the Main line doesn't name, `table_set` its text; the hooks already mark it ⚙️ while you work and ❓ while you wait on an answer. Agent notes and Main line text stay under 60 characters, without paths or backticks: the pane is narrow.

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

<!-- skill:skip start -->

```text
## Learnings

[shop-api] sessions on Workers: the cold start breaks the SSR cache, so they stay on Node
auth stays in a cookie session: partner SSO requires cookies
```

<!-- skill:skip end -->

<!-- skill:skip start -->

## Status reference

| Status     | Emoji | Who acts | Meaning                                                      |
| ---------- | ----- | -------- | ------------------------------------------------------------ |
| running    | ⏳    | agent    | working in the background                                    |
| discussing | 💬    | human    | a finding or question under discussion                       |
| answer     | ❓    | human    | questions waiting                                            |
| review     | 👀    | human    | to inject, to validate, findings to triage, nothing to apply |
| apply      | 📥    | human    | ready to apply                                               |
| test       | 🧪    | human    | applied, to test and commit                                  |
| blocked    | 🚧    | human    | its environment stopped it: fix and resume                   |
| closed     | —     | —        | finished, hidden, kept in the journal                        |

The kind is shown as a tag before each agent's name, its kind's `abbr`: `[rs]` research, `[pl]` plan, `[im]` implement, `[rv]` review, or a custom kind's own; then its next action. `⚙️`, `❓` and `⚠` are not agent statuses: the hooks set them on the Main line while the main agent works (⚙️), waits on an `AskUserQuestion` answer (❓), or after its turn ended on an error (⚠, until the next turn).

"Waiting on you" is ordered test first, since an applied agent ties the repo up, then questions, then by next action: validate, triage, apply, inject, then the rest, then the reviews whose open findings were all deferred, the agent waiting longest first inside each. `queue_reorder` pins named agents first in the given order (`📌`); each pin lasts until that agent's status changes or a Later puts it off.

## What the human sees

- `rucher status --watch` in a side pane: the Main line (`idle` when the main agent has nothing on), the numbered "Waiting on you" list with each agent's kind and next action, one block per job with its open agents (one waiting on another agent shows `→ <agent>`, back in "Waiting on you" once that agent closes), and the legends pinned to the bottom.
- `rucher log` for the journal: started, finished, answered, injected, promoted, applied, tested, committed, pushed, pr, triaged, dropped, with report links, commit shas and PR links.
- Nothing about status in the chat.

<!-- skill:skip end -->

<!-- skill:skip start -->

- Agents, kinds and next actions for the human: [agents.md](agents.md). The pane: [status-pane.md](status-pane.md). Sessions: [sessions.md](sessions.md).

<!-- skill:skip end -->

<!-- skill:skip start -->

## Where the rules live

- **System prompt:** a session started with `rucher` gets the core rules below appended to its system prompt. Forks inherit it, and a fork paired with its agent gets its kind's contract from the `SubagentStart` hook, which reaches the fork without entering the main's context; named sub-agents (`Explore`, `general-purpose`, your own agents) get the sub-agent rules from that hook instead.
- **Skills:** the rules above, without its reference tables, is the plugin's `rucher` skill. The next-action steps are generated from [actions/](actions/) and each kind's contract from [kinds/](kinds/) into Carnet, which returns them when needed: `agent_report` gives the steps for the agent's state, a fork gets its contract at start and from `agent_brief`. It loads itself when you ask Claude for forks or parallel work, or with `/rucher`. The kinds' launch and final-action skills are generated from [kinds/](kinds/).
- **Server instructions:** the Rucher MCP server tells every session which tool to use when; none of these rules there.

Each rule section is a generic block, then a code block with what only the code domain knows (applying, committing, pushing): a session gets both, the generic lines first. `~/.config/rucher/prompt.md` replaces the core rules, generic and code, and `prompt.md` in a workspace's definition (`~/.config/rucher/workspaces/<name>/`) adds rules for that workspace. The global rules of `~/.config/rucher/rules/*.md` follow, whether or not `prompt.md` replaced the core rules. Claude Code keeps a session's system prompt until the conversation is compacted, so new rules reach a running session only after its next compaction, or in a new session.

### Core rules

<!-- prompt:core start -->

- Agents work in parallel; the human handles their results one at a time, in the order they choose.
- The human decides: only they launch agents and ask for a report or its next action. Agents propose.
- Agent statuses, the Main line and the journal live in Carnet: update them through its tools before and after each piece of work, so the human's pane stays true. Status files and status updates in the chat duplicate it.
- When an agent finishes, say only "<name> finished, report ready", and leave its report and final message alone until the human asks for them or its next action (/rucher:next), even when answering about something else: the human picks what to handle and when.
- Agents follow their kind's contract: a report in a file ending with Learnings, agent_done as their last tool action, then one line that carries no results. The main sorts their Learnings at the end of a step.
- Instructions stack from general to specific, the more specific winning: Rucher rules, workspace instructions, the human's instructions for a repo, the repo's files, then session files. None overrides a kind's contract: its access, deliverable and final action.
- The rucher skill holds the rules: load it to launch agents or handle their results.
- Search a spec with `spec_read`, not its files.

<!-- prompt:core end -->

<!-- prompt:core-code start -->

- Only the human applies, tests and commits an agent's work. Agents do not commit, push or stash.

<!-- prompt:core-code end -->

### Server rules

A session of the [Rucher server](server/sessions.md#server-sessions) (interface `rucher`) gets these rules instead of the core rules: the server runs its agents and shows their state, so its main needs no launch procedure. `~/.config/rucher/prompt.md` replaces only the core rules; a workspace's `prompt.md` applies to both. After them comes the rule on [heavy commands](server/limits.md#heavy-commands), which cold agents and orchestrators get too and a fork inherits.

<!-- prompt:server start -->

- The human handles results one at a time, in the order they choose, and decides: you propose.
- Keep the Main line and the journal with Carnet's tools: status files and chat updates duplicate them.
- At the end of a step, propose where each learning goes; the human decides.
- Instructions stack from general to specific, the more specific winning: Rucher rules, workspace instructions, the human's instructions for a repo, the repo's files, then session files.
- Only the human launches agents. When they ask, `agent_create` registers the agent and the server runs it: no launch call to make. Your own idea, a report's Spawn, or unsure they asked: `launch_propose`, and the human launches it. A job's next step and a triage's agents stay with `agent_create`. A fork asked for during your turn starts when it ends, with the whole turn.
- A message whose text starts, after any rucher-context block, with "Launch request N" is the human's launch request. Answer it with `launch_prepare` for proposal N and never launch: the proposal holds what you prepared, the human launches it. Keep the kind the human chose.
- A `<rucher-context>` block is information from the server, such as an agent launched or ended: take it into account, never acknowledge or answer it.
- A `<rucher-wake>` is not orders: only its `<supervisor-reply>` is the human's. With `ends`, go on only if told to.

<!-- prompt:server end -->

<!-- prompt:server-code start -->

- Only the human applies (`agent_apply`), tests and commits. Don't commit or push unless asked.
- Leading a job, never run a test suite or a build: its verify steps do. Commit its work once it is applied and `apply.check`, when set, passed, as the human allows.

<!-- prompt:server-code end -->

### Server agent rules

An agent the Rucher server runs gets these rules: a cold agent in its system prompt, after its kind's contract; a fork in its first message, since it keeps the main's system prompt.

<!-- prompt:server-agent start -->

- You are an agent of a Rucher server session: the human follows your status in Carnet, through the server.
- Write your report to the path your first message names, not to a scratchpad: the server keeps it there.
- `agent_update` at meaningful progress, `agent_done` as your last tool action, then one line that carries no results.
- Writes outside your workspace, report and notes are refused.
- Search a spec with `spec_read`, not its files.

<!-- prompt:server-agent end -->

<!-- prompt:server-agent-code start -->

- Do not commit, push or stash: the human does.

<!-- prompt:server-agent-code end -->

## Workspaces on disk

Where a workspace lives and how its run directory is rendered: [workspaces.md](workspaces.md).
<!-- skill:skip end -->
