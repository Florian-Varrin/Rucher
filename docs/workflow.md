# Multi-agent workflow

<!-- skill:skip start -->

The rules of the game for a Claude Code session that drives sub-agents (forks) with Rucher. This file is the single source of truth: the Carnet server instructions and tool descriptions summarise it, and the plugin's `rucher` skill is generated from it (`pnpm run build`).
<!-- skill:skip end -->

## Principles

- **Work can be parallel. Review stays sequential.** Forks work at the same time; the human handles their results one by one, in the order they choose.
- **Nothing prints unless asked.** A fork that finishes is announced in one line. Its report waits in a file.
- **The human keeps the hand.** Only the human launches agents, asks for their report and its next action, applies, tests and commits. Agents propose, they never push.
- **Data, not rewritten text.** Agent statuses, the Main line and the journal live in Carnet, written through tools. Nobody writes status files, nobody describes status updates in the chat. The human watches `rucher status --watch`.

## Agent kinds

Every agent has a kind. The kind sets what it may do, the shape of its report and its next action.

| Kind        | Role                                    | Writes code                  | Runs as                     | Next action           |
| ----------- | --------------------------------------- | ---------------------------- | --------------------------- | --------------------- |
| `research`  | answers one question                    | no                           | fork, or cold with `--cold` | inject                |
| `plan`      | plans a task, asks its open questions   | no                           | fork                        | validate              |
| `implement` | implements a task in its own worktree   | yes                          | fork with a worktree        | apply                 |
| `review`    | reviews an implement agent or main      | no                           | cold, fork with `--fork`    | triage                |
| `free`      | does its task, declares its deliverable | in a worktree given at start | fork                        | from what it declares |

Gathering information (how something works, why it behaves so, what exists) goes to research, even when a fix is likely afterwards. Plan is for a change whose approach must be planned. A plan agent is always a Rucher fork started with `agent_start` (`kind: plan`), never Claude Code's built-in `Plan` subagent or plan mode.

- **Launch:** `/rucher:start <kind> <task> [--fork|--cold]` launches any kind, custom ones included: `agent_start` resolves the kind and returns the exact `Launch:` line, a fork or the cold agent of the kind's built-in root (`rucher:review` for a `security-review`). The kind's contract reaches the agent from Carnet, never through the prompt: a fork gets it from its start hook and `agent_brief`; a cold agent from its definition, or from `agent_brief` when its kind has a contract of its own. A request in words ("start a research on …") goes through the same skill.
- **Next:** `/rucher:next [agent] [--text]` shows the summary of the agent's report from `agent_report`, then the gesture it waits for and the options of its kind's `then`, from what it hands in; without a name, it takes the first agent of "Waiting on you". Requests in words go through it too: "auth report", "inject auth", "validate cache", "ask me the questions of cache in text", "apply webhook", "triage the review of webhook", "handle the next one".
- **Never on your own.** The main agent shows a report and runs its next action only when the human asks for it, and asks back when the agent meant is unclear. It may only say that an agent is ready.

<!-- skill:skip start -->

- **Guard:** a `PreToolUse` hook denies what a kind forbids, where an exact check exists: Edit, Write and NotebookEdit outside the scratchpad (and a read-only agent's sandbox) or outside a worktree agent's worktree (a cold implement with no row: only the scratchpad), and a `git commit`, `push` or `stash` call from any fork (a real call, not text that mentions one), except commit and stash run inside a sandbox. Other shell writes are the contract's job, since no pattern catches them all. For the main agent, the same hook denies the built-in `Plan` subagent, plan mode while a plan agent waits for its fork, and an `Agent` call that names a registered agent with another kind's subagent type. When the workspace named by `RUCHER_WS` or `--ws` cannot be opened, a fork with no row is denied those tools; if the session was never recorded, `EnterPlanMode` and the built-in `Plan` launch are denied too.

<!-- skill:skip end -->

- **A cold agent** (this plugin's `rucher:<kind>` agents, one per built-in kind) does not see the conversation. The main writes it a `mission` of a few lines and passes what it starts from as `attachments` to `agent_start`, by reference: documents by path, another agent's plan or "For the main", findings, notes. It never pastes them. The agent reads the whole with `agent_brief`, with the session's reference documents and the workspace notes. A fork sees the conversation.

## Roles and tools

<!-- skill:skip start -->

| Who        | Calls                                  | When                                                                                                                              |
| ---------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Main agent | `agent_start`                          | right before launching an agent, with its kind                                                                                    |
| Main agent | `agent_step`                           | at each step of an agent's work: answered, applying, applied, tested, committed, dropped                                          |
| Main agent | next-action tools                      | when the human asks: `agent_inject`, `agent_questions` and `agent_answer`, `agent_promote`, `review_findings` and `review_decide` |
| Main agent | `table_set` / `table_clear`            | the Main line: what the main agent works on when no agent names it                                                                |
| Main agent | `agent_update` / `agent_drop`          | for moves `agent_step` does not cover, and `blocked_on` when an agent waits on another agent, never 💬 discussing for that        |
| Main agent | `queue_reorder`                        | to pin the handling order when the human asks                                                                                     |
| Main agent | `agent_list`                           | to recall where things stand, with each agent's kind and next action                                                              |
| Main agent | `note_add` / `note_drop`               | at the end of a step: what no repo's instructions hold                                                                            |
| Agent      | `agent_update` (`running`, short note) | at meaningful progress                                                                                                            |
| Agent      | `agent_brief`                          | first, when its prompt says so (every cold agent): its mission, the documents to read and what the main attached                  |
| Agent      | `agent_done`                           | as its last tool action, with the report path, its questions or findings, then a one-line reply without results                   |
| Both       | `note_list` / `note_cite`              | before trying an approach; cite a note when it changed what you did                                                               |

<!-- skill:skip end -->

Update **before and after** each piece of work, never batched at the end of a turn. The hooks show ⚙️ whenever the main agent works and ⏸ while it waits on an answer, so a forgotten `table_set` only loses the label. Notes and Main line text stay under 60 characters, without paths or backticks. When you start work of your own that the Main line doesn't name, `table_set` its text.

## Launching an agent

An agent works alone, writes its report to a file, updates its status, then waits.

- Pick a short name for the task (what the human will read in the status pane), never a kind word like `plan` or `rv`, since an agent keeps its name when promoted (`INVALID_NAME`), and a one-line task. Call `agent_start` with both and the kind, then launch the agent in a later message, so it exists before it starts.
- A workflow name in place of the kind starts a [workflow](workflows.md) run at its first step (`from` for another). After each gesture, `agent_report` leads with the run's next step: follow it.
- Launch it with the agent name as the Agent tool `description`, and a prompt that starts with ``You are agent `<name>`.``, cold agents included. The hooks pair agents with Carnet by that name; start order is only a fallback, corrected at the fork's first guarded call.
- The prompt states: the agent name, the task, the exact base commit, where to write the report (`<scratchpad>/<name>.md`), and ``Your contract and brief: `agent_brief` with your name.``. The contract says the rest: the report sections, questions and findings through `agent_done` only (Carnet adds them to the report), `agent_done` as the last tool action, then a one-line final message without results (`<name> done, report written`). The report ends with a `## Learnings` section (see [Memory](#memory)). Until the agent has really stopped, the pane shows it as `⏳ running · reporting`.
- Agents never commit, push or stash. An agent writes its report only to its scratchpad; `agent_done` copies it into the workspace.
- Only an agent whose kind works in a worktree gets one (implement, or free with `--worktree`), and only when the human allows worktrees. First step, always: `git reset --hard <exact base commit>`, then reinstall dependencies with the lockfile frozen, because worktrees can be created from stale commits.
- Worktrees live under the run directory's `worktrees/<session>/`, on branches under `branches.prefix` (`rucher/<session>/<name>-<suffix>`), named by `WORKTREE_REQUIRED`. Remove the worktree and its branch once the work is committed in the main repo; `rucher sessions clean` removes those left behind.

### Promoting an agent

An agent can continue under another kind: a research into plan or implement, a plan into implement once its plan is validated. The same agent keeps its name and its history, and its previous report is kept beside the new one (`<name>.research.md`, `<name>.plan.md`). A sandbox stays on a promotion to plan and is removed on a promotion to implement.

It continues as a fork, keeping its context, or cold, as a new launch briefed with its kept report. An agent that ran cold always continues cold; a fork continues as a fork unless the human says `--cold`, or the new kind runs cold by default.

1. For implement, when the human allows worktrees, `agent_promote` without `worktree` first: its `WORKTREE_REQUIRED` error gives the `git worktree add` command, run it in the agent's repo. Without worktrees, pass `worktree: false`.
2. `agent_promote(name, kind, worktree, base_commit)`, with `kind` always given, plus `cold: true` and a `mission` to continue cold: the agent becomes that kind and ⏳ running, and its result says which way it continues.
3. Fork: `SendMessage` to the fork: the `message` line `agent_promote` returned (its new contract comes from `agent_brief`), and the task. For implement, also the answers, the worktree, the first step (reset, frozen install), and to adjust the plan to the answers before implementing.
4. Cold: launch `subagent_type: rucher:<root>`, the cold agent of the kind's built-in root, with ``You are agent `<name>`.`` and the report path; the kept report is attached, and the brief gives the worktree.

## When an agent finishes

- The main agent says one line in the chat: `<name> finished, report ready`. Nothing more: no summary, no figures, no questions from the report, no action on it, even when the agent's final message carries results or when the human asks about something else. A report is presented only when the human asks for it (`/rucher:next`); the reports of other agents stay held, also when several finish together.
- `agent_done` copies the report to the report destination `agent_start` returned: `<run directory>/reports/<name>-<id>.md`, in the workspace's run directory, outside the repos, never committed. One file per agent; the answers and decisions are appended there.
- The agent then waits on its next action: research 👀 (inject), plan ❓ with questions or 👀 (validate), implement 📥 (apply) or ❓ with questions, review 👀 (triage), free from the deliverable it declares.
- When the human asks for a report, `agent_report` gives its summary instead of the main agent reading the whole file into context. The human reads a report in full with `rucher report <name>` in a terminal, outside the conversation.
- Questions answered outside `agent_answer`: `agent_step answered` moves the agent on, or pass `next` (`running` if it resumes).

## Applying a fork

An implement agent's work is applied through `/rucher:next`: `agent_report` gives the steps, from [actions/apply.md](actions/apply.md).

Dropped work: revert it in the main repo, keep its patch in the scratchpad, promote its `Learnings` (a dropped agent is the best source of `dead_end` notes), then `agent_step dropped` with the reason as `note`. The event journal keeps the trace.

## Keeping the main lean

Every fork inherits the main's context, on every turn: what the main holds, each fork pays again.

- Brief agents by reference: report, spec and plan paths, attachments, never pasted text.
- After `agent_report`, ask the decision without restating its summary; after a commit, one line with the sha.
- Keep `AskUserQuestion` to the decision and its context.

## Memory

Notes hold what no repo's instructions can: cross-repo facts, decisions in flight, dead ends, this machine's setup. A session gets a few at start; `note_list` finds the rest.

- **Agents never call `note_add`.** A report ends with a `## Learnings` section: candidate notes, one per line, `<kind> [<repo>, ...] <text>`, kind `learning`, `dead_end` or `decision`, repos only when the note holds for some repos of the workspace. Write `none` when there is nothing.
- **The main agent sorts Learnings once per step, at its end**, never on the fly: an agent's when its work is applied, injected, closed or dropped, and its own. A learning about one repo goes to that repo's instructions, or to the workspace's `repos/<repo>.md` when it can't be committed there: propose the line, the human decides. A note takes the rest: one claim with its reason, under 200 characters, no backticks or markdown.
- **Before trying an approach**, check the notes in context, and `note_list` with `repo` or `query` when in doubt: a `dead_end` exists to stop the next session from hitting the same wall.
- **`note_drop`** when a note proves wrong or outdated, with the reason; add the corrected note first and pass it as `replaced_by`.
- **`note_cite`**, for agents and the main agent alike, only when a note changed what you did, with what it changed (`avoided the Workers migration, #14`). Never for a plain read.

<!-- skill:skip start -->

```text
## Learnings

dead_end [shop-api] sessions on Workers: the cold start breaks the SSR cache
decision auth stays in a cookie session: partner SSO requires cookies
```

<!-- skill:skip end -->

<!-- skill:skip start -->

## Status reference

| Status     | Emoji | Who acts | Meaning                                    |
| ---------- | ----- | -------- | ------------------------------------------ |
| running    | ⏳    | agent    | working in the background                  |
| discussing | 💬    | human    | a finding or question under discussion     |
| answer     | ❓    | human    | questions waiting                          |
| review     | 👀    | human    | to inject, to validate, findings to triage |
| apply      | 📥    | human    | ready to apply                             |
| test       | 🧪    | human    | applied, to test and commit                |
| closed     | —     | —        | finished, hidden, kept in the journal      |

The kind is shown as a tag before each agent's name, its kind's `abbr`: `[rs]` research, `[pl]` plan, `[im]` implement, `[rv]` review, or a custom kind's own; then its next action. `⚙️`, `⏸` and `⚠` are not agent statuses: the hooks set them on the Main line while the main agent works (⚙️), waits on an `AskUserQuestion` answer (⏸), or after its turn ended on an error (⚠, until the next turn).

"Waiting on you" is ordered test first, since an applied agent ties the repo up, then questions, then by next action: validate, triage, apply, inject, then the rest, then the reviews whose open findings were all deferred, the agent waiting longest first inside each. `queue_reorder` pins named agents first in the given order (`📌`); each pin lasts until that agent's status changes.

## What the human sees

- `rucher status --watch` in a side pane: the Main line (`idle` when the main agent has nothing on), the numbered "Waiting on you" list with each agent's kind and next action, the agents waiting on another agent ("Waiting on agents", back in "Waiting on you" once that agent closes), the running agents, and the legends pinned to the bottom.
- `rucher log` for the journal: started, finished, answered, injected, promoted, applied, tested, committed, triaged, dropped, with report links and commit shas.
- Nothing about status in the chat.

<!-- skill:skip end -->

<!-- skill:skip start -->

- Agents, kinds and next actions for the human: [agents.md](agents.md). The pane: [status-pane.md](status-pane.md). Sessions: [sessions.md](sessions.md).

<!-- skill:skip end -->

<!-- skill:skip start -->

## Where the rules live

- **System prompt:** a session started with `rucher` gets the core rules below appended to its system prompt. Forks inherit it, and a fork paired with its agent gets its kind's contract from the `SubagentStart` hook, which reaches the fork without entering the main's context; named sub-agents (`Explore`, `general-purpose`, your own agents) get the sub-agent rules from that hook instead.
- **Skills:** the workflow above, without its reference tables, is the plugin's `rucher` skill. The next-action steps are generated from [actions/](actions/) and each kind's contract from [kinds/](kinds/) into Carnet, which returns them when needed: `agent_report` gives the steps for the agent's state, a fork gets its contract at start and from `agent_brief`. It loads itself when you ask Claude for forks or parallel work, or with `/rucher`. The kinds' launch and final-action skills are generated from [kinds/](kinds/).
- **Server instructions:** the Carnet MCP server tells every session which tool to use when; no workflow rules there. A session started without `rucher` gets the core rules from the `SessionStart` hook instead.

`~/.config/rucher/prompt.md` replaces the core rules, and `prompt.md` in a workspace's definition (`~/.config/rucher/workspaces/<name>/`) adds rules for that workspace. Claude Code keeps a session's system prompt until the conversation is compacted, so new rules reach a running session only after its next compaction, or in a new session.

### Core rules

<!-- prompt:core start -->

- Work can be parallel, review stays sequential: forks work at the same time, the human handles their results one at a time.
- The human keeps the hand: only the human launches agents, asks for their report and its next action (inject, validate, apply, triage), applies, tests and commits. Agents propose, they never push.
- Status lives in Carnet: agent statuses, the Main line and the journal go through the Carnet tools, never into status files nor chat updates. Update before and after each piece of work.
- When an agent finishes, say only "<name> finished, report ready". Never summarise, quote or act on its report or final message until the human asks for that report or its next action (/rucher:next), even when answering about something else.
- Agents never commit, push, stash or record notes. An agent follows its kind's contract, writes its report to a file ending with a Learnings section, calls agent_done as its last tool action, then replies with one line that carries no results, such as "<name> done, report written". Only the main agent records notes, at the end of a step.
- Instructions stack from general to specific, the more specific winning: Rucher rules, workspace instructions, the human's own instructions for a repo, the repo's own files, then the session files. None overrides your kind's contract: its access, deliverable and final action.
- To launch agents or handle their results, load the rucher skill: it holds the full workflow.

<!-- prompt:core end -->

## Workspaces on disk

Where a workspace lives and how its run directory is rendered: [workspaces.md](workspaces.md).
<!-- skill:skip end -->
