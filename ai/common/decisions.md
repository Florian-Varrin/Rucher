# Decisions

Choices that hold today, with their reason. A decision that changes is edited here in the same commit as the code.

## Product

- **The human keeps the hand.** Only the human launches agents, asks for a report and its next action, applies, tests and commits; agents propose and never commit, push or stash. Reason: review stays sequential (`docs/manifesto.md`).
- **On top of Claude Code, not instead of it.** Rucher drives the official `claude` binary, its sessions, forks, hooks and MCP, with the user's own subscription. It never reads or reuses the OAuth token and has no hosted version (`README.md`).
- **Logic in Carnet, few model tokens.** Tools infer state and defaults, one call per step, short text results. The model never maintains state or views by hand.
- **Injected context is a budget.** Every session rereads the plugin's MCP texts, skill descriptions and hook output on each turn. Hooks inject only what the conversation lacks (resume: one line, notes in a small part at start and after compaction with other repos only counted, nothing on prompts or tool calls), full state is one tool call away, and a test caps the MCP instructions and tool definitions. `RUCHER_HOOK_DEBUG=1` with `rucher hook debug` measures the hooks.
- **Notes hold what no repo can.** Carnet notes keep cross-repo facts, decisions in flight, dead ends and machine facts. A learning about one repo goes to that repo's own instructions, or to the workspace's `repos/<repo>.md` when it can't be committed there; the main proposes, the human decides. Repo instructions and notes otherwise say things twice and cost context on every session.
- **The main's context is the multiplier.** Every fork inherits it on every turn, so procedures and contracts live in Carnet and arrive when needed: `agent_report` ends with the next-action steps for the agent's state, a plan inject is an outline (steps and files), a fork gets its contract from the `SubagentStart` hook and `agent_brief`, never pasted in its prompt. `/rucher:next` is a thin skill, and the `rucher` skill leaves reference tables to the docs. Steps are generated from `docs/actions/*.md` and contracts from `docs/kinds/*.md` into `packages/carnet/src/prompt/`.
- **Carnet is always faithful.** "Main working" comes from hooks (turn start and main tool use set it, Stop clears it), never from a model-driven flag, which goes stale when a call is forgotten.
- **No commit, apply or orchestration kind for forks.** Applying stays the main agent's step, one fork at a time.

## Workspaces and sessions

- **Nothing is written inside a repo.** A workspace's definition and run directory live in the user's config and data dirs; repos are referenced by path (`docs/workspaces.md`).
- **A repo never picks the workspace.** Resolution order is option, env (`RUCHER_WS`), run directory, then a picker in a terminal or an error, since a repo can belong to several workspaces.
- **A session's cwd is set once at launch** and never by later hooks, since Claude Code files the transcript under the launch cwd. The run directory path changes only through `rucher ws rename`, which moves the transcripts too.
- **`ws rename` and `ws merge` refuse while a session of either workspace runs**, with no force: a running MCP server holds the old name.
- **A workspace source holds `AGENTS.md` or `CLAUDE.md`, never both**, so rendering never has to choose silently.
- **Sessions started without `rucher` get the full core rules at SessionStart**, so the MCP server instructions stay limited to tool selection.
- **Conversation text is searched by default**, text only (no tool calls or outputs, thinking, images or injected reminders), capped per message and per session; `RUCHER_SEARCH_TRANSCRIPTS=0` opts out. The index stays on the machine with the transcripts it comes from.
- **`rucher find` computes each session's recap when it shows it** (Main line, agents waiting, last journal events) rather than storing one: a stored recap goes stale on resume. `sessions.summary` is kept for a model-written summary.

## Agents

- **Overdue agents are published by sweeps, never by reads**: `sweepOverdue` (an agent done for 120 s whose `SubagentStop` never came) runs at the `Stop`, `SubagentStop`, `UserPromptSubmit` and `SessionEnd` hooks and on each `rucher status --watch` tick, which then rewrites the status line of the sessions it moved. Stop and SessionEnd alone would leave a fork running while the main is idle.
- **Only `RUCHER_AGENT_ID` marks an injected MCP identity**: in host mode `RUCHER_SESSION_ID` is the launcher's session (a fork's parent, a stale id after a resume), so the MCP reads it only beside `RUCHER_AGENT_ID`, and then binds every call to that agent (`caller` on each tool; `AGENT_BOUND` otherwise). Hooks of such a process exit at once: the server tracks it.
- **`agent_brief` is a write**: its first call is the "brief received" action that logs `briefed`.
- **The changes feed is written by SQL triggers**, not by each action: no write path can forget it, CLI, hooks and migrations included. Rows are kept 7 days, by age across every workspace, purged at `SessionStart` next to the session purge.

- **A kind never extends `free`** (or any kind whose deliverable is `{ declared: all }`; `rucher kinds check` refuses it). Free is the general case of the engine, not a base: it has nothing to inherit, its defaults are the most permissive and unsafe to inherit, and a kind extending it would have no built-in root whose cold agent runs it.
- **An invalid kind replacing a name gives way to the valid definition below it**, with the problem reported, so a broken override never removes a built-in. Profiles keep dropping the name.
- **`agents.kind_def` is never null**: migration 20 gave older agents the built-in definition of their kind as frozen in that migration, never the generated one, and code reads the snapshot with no fallback to the registry.
- **Every agent has a kind**, any registered one, and `agent_start` refuses a start without one, or a worktree on a kind whose `access` has no `worktree`. A model that forgot the kind used to get a silent default.
- **Research vs plan:** gathering information goes to research even when a fix is likely; plan is for a wanted change. A plan agent is always a Rucher agent (fork, or `rucher:plan` cold), never the built-in `Plan` subagent or plan mode; the guard denies those launches.
- **Research is a fork by default**, cold only on request, since a cold agent misses the decisions made in the conversation. **Review defaults to cold**, for an independent view; `--fork` is allowed, since `mode` is only a default.
- **Plan and implement run as a fork by default, cold with `--cold`.** A fork inherits the whole main conversation, so it starts at the main's size and re-reads it every turn; a cold agent starts small from its brief. The mode is the `mode` field of the kind definition, changed per launch, with no config key. A kind with no built-in in its `extends` chain has no cold agent and runs as a fork only. Implement is meant to default to cold once measured on real tasks (`rucher log` shows each agent's token use). An agent that ran cold continues cold when promoted: a new launch briefed with its kept report, since a resumed subagent keeps its type and tools.
- **One launch command for every kind, `/rucher:start <kind|workflow>`**, a plugin skill that holds nothing per kind: `agent_start` resolves the kind and returns the exact `Launch:` line (fork, or `rucher:<root>` with its model). The per-kind `/rucher:start:<kind>` commands were removed. A cold custom kind runs as the cold agent of its built-in root, with no agent definition generated per kind; its contract reaches it by `agent_brief` from `kind_def`, only when it differs from the root's, which the definition already holds. A fork's contract always comes from `kind_def`. `rucher:free` has no tool fence: the guard fences it by the access kept on the agent.
- **An agent name never holds a kind word or tag** (`agent_start` refuses it), since an agent keeps its name when promoted. The words come from the kind registry (every name and `abbr`, the workspace's included), plus a few aliases of the built-ins. Reviews are named `<target>-check`.
- **An agent row is keyed by id, and a name is unique among open agents only.** A new start keeps the closed row, so that agent's questions, findings and events stay.
- **Per-agent behaviour comes from its kept definition, never a kind name**: the guard reads `access` (a list's first value, or `worktree` when started with one), the launch check reads `mode` and the cold agent of the built-in root, `target: required` takes another agent working in a worktree or `main[:<range>]`, applying needs worktree access, and promotion follows the `promote` steps of `then`.
- **The guard keeps only exact checks:** file-tool paths, `git commit/push/stash`, main launches. Other shell writes are the contract's job, since a regex cannot tell a writing command.
- **Read-only kinds may write under Claude Code's per-user temp folder**, because the hook cannot see an agent's own scratchpad path.
- **Sandboxes follow `access: read-only`** (review included): a worktree agent has its worktree. **A sandbox lives only under the run directory's `sandboxes/`** and Carnet removes it on close, so deleting it can never reach a repo or the human's files.
- **Cold plugin agents deny write tools** instead of listing allowed ones, since Carnet tool names change with the plugin's install name.
- **Waiting on another agent is `blocked_on`, a derived view, not a status**, so no release write can be missed.
- **Waiting on you is ordered by Carnet**: test first (an applied agent ties up the main repo), then answer, validate, triage, apply, inject, the rest, then reviews whose open findings are all deferred; inside a rank, the longest waiting first (`status_since`). A `queue_reorder` pin lasts until the agent's status changes. `/rucher:next` without a name takes the first of this list as Carnet resolves it, not the model.
- **Questions and findings are numbered at storage**, findings blocking first, so the numbers the human answers match the display.
- **Review triage runs in two passes:** what to do with every finding first, then one grouped "how" for the fixes. Later records `deferred`: the review stays open, and its sent findings are delivered at the end of each round (`delivered_at`), not only at the close.
- **A review has no agent-level Later, Modify or Close before triage.** Its `then` steps are its per-finding routes, and Later per finding already covers the universal gestures; a block before triage would add a question to every triage.
- **A finding routed to a new agent is `spawned`** with the planned name and kind; the agent started with a `findings` attachment is linked to it (`spawned_agent`). `fixed` means fixed in main.
- **A cold agent's brief is a mission plus attachments by reference, read by the agent itself** (`agent_brief`), never pasted by the main: the main's tokens are paid once for a few lines, not twice for a whole context (`docs/references.md`). `review_brief` and `review_context` were removed for it.
- **Attachments store agent ids, never names**, so a later agent with the same name never changes a brief. A review's target is not an attachment: the brief reads `agents.target`.
- **Reference documents are stored by path and read live, never inlined in a brief**: title, path and size only; the agent opens what it needs. An agent's own documents are scope `agent` rows its `ref` attachments point to, the one link, like `spawned_agent` for findings.
- **The reviewer gives a route for every finding**, the recommended one while it applies; otherwise the first applicable step of the review's `then` is the default (`send back` while the target takes it, else `in main`). No severity rule: a blocking finding the reviewer left without a route defaults to in main. Routes are `then` steps per item: `send back` = `resume source`, `in main` = `inject`, a kind = `spawn <kind>`; stored under their old names, mapped in `end-steps.ts`.
- **Inject never closes an agent**, for any kind: it only feeds the main, as is or summarized; Close is its own step, offered right after. Showing a plan at its validation reads the deliverable, it is no inject.
- **`spawn <kind>` never ends the spawning agent's gesture**: implement's `then` is `[apply, spawn review]`, and the implement stays on 📥 apply while its review runs.
- **Statuses and next steps follow the deliverable, never a kind name**: gestures come from `supervisor`, or from the declared deliverable in the order question, plan, read, triage, apply; the then options are filtered by applicability and by the host's `thenPrimitives`, the agent's `recommended_then` first. A recommendation that does not apply is dropped at `agent_done`, with one line in its result.
- **A declared kind's `then` defaults to what fits its deliverable**: inject for a report or findings (a plan is validated, not injected), apply for a worktree, a promotion to each kind whose deliverable comes later in `DELIVERABLES`, a spawn of each target kind on a worktree, and for findings a spawn of each kind that starts on its own.
- **Every `agents.status` write goes through `statusChangeSql` or the shared close clause** (`packages/carnet/src/agents.ts`): a bulk close that set only `status` once let a pending status reopen the agent.
- **MCP tool results are text only**: Claude Code shows the model `structuredContent` instead of text when both are present.

## Releases

- **Three packages, independent versions; the plugin takes the CLI's.** The release workflow publishes `@rucher/protocol` first, then `@rucher/carnet` and `@rucher/cli`. Betas from `staging`, stable from `master`, work on `develop` (`CONTRIBUTING.md`).

## Configuration

- **Config files are JSON; definitions are markdown with YAML frontmatter**, parsed at runtime by the `yaml` package (frontmatter only). Profiles, kinds and workflows need nested values (`gestures: { commit: human }`, `then: [a, b]`), which a hand-written subset parser would have to cover anyway.
