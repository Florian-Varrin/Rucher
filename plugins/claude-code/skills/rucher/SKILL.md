---
name: rucher
description: Rucher multi-agent workflow. Use when the human asks to start, run, review or apply forks, work in parallel, see what is waiting, or invokes /rucher.
---

<!-- Generated from docs/workflow.md by pnpm run build. Do not edit. -->

# Multi-agent workflow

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

- **A cold agent** (this plugin's `rucher:<kind>` agents, one per built-in kind) does not see the conversation. The main writes it a `mission` of a few lines and passes what it starts from as `attachments` to `agent_start`, by reference: documents by path, another agent's plan or "For the main", findings, notes. It never pastes them. The agent reads the whole with `agent_brief`, with the session's reference documents and the workspace notes. A fork sees the conversation.

## Roles and tools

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
