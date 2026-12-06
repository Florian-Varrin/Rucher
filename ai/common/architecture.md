# Architecture

How the parts fit together today. Commands, files and statuses are described in `docs/`; this file gives the shape and the reasons.

## One database, one library

- `@rucher/carnet` holds all logic and state: one SQLite database per user (`node:sqlite`, WAL, no native dependency, Node 24+), shared by every workspace. Paths follow XDG; `RUCHER_HOME` puts everything under one folder (`docs/reference/files-and-env.md`).
- Schema migrations are an array in `packages/carnet/src/db/schema.ts`, versioned by `PRAGMA user_version`, run under `BEGIN IMMEDIATE` on the first open by any command. A newer database than the code is refused (`SCHEMA_TOO_NEW`).
- Data access is one function per operation taking a `Ctx { db, now, workspace }`; errors are one `CarnetError` with a code union (`docs/reference/errors.md`).
- **Actions are the facade's write methods**, one transaction each (`transaction` in `db/transaction.ts`: `BEGIN IMMEDIATE`, or a savepoint inside an open one, so actions nest). Each returns a typed result. Composite flows (`agents.finishWith`, `answer`, `step`, `findings.decideAndClose`, `sessions.move`, `sessions.drop` with purge, `workspaces.archive`) live in `packages/carnet/src/actions/` and are reached only through the facade; zod shapes of their inputs, keyed by the protocol's draft method names, are in `actions/schemas.ts` (business rules keep their own codes). MCP tools and CLI commands only parse, call one action and render its result (`answerText`, `decideResultText`, `stepText`); `actions.test.ts` checks that no write SQL lives outside the data-access modules and that no adapter calls a low-level write function. `ws rename` and `ws merge` move files first and write their rows in their own transaction, so they run outside an outer one.
- `Carnet` (`carnet.ts`) is the facade bound to one workspace. `CarnetStore` (`store.ts`) holds the one connection and gives each workspace its `Carnet`, routing a session by its row (`forSession`), so one process can serve every workspace; ids stay global. The CLI and hooks open a store through `openCarnet`, `openResolvedCarnet` or `openWorkspaceCarnet` and use the one `Carnet` it gives.
- Definitions are cached by file stamp (name, `mtimeMs`, size, inode): `loadLayered` per set of folders, `loadWorkspace` per `workspace.json`. A changed file reloads only what reads it; the store rebuilds a workspace's `Carnet` when its `workspace.json` changes.
- The CLI is a thin layer: citty parses, commands are plain functions taking an `Io` object, so tests run without spawning processes.

## Three writers into Carnet

1. **The MCP server** (`packages/carnet/src/mcp/`, started by `rucher mcp` (`rucher serve` stays an alias), registered by the plugin as server `carnet`): the tools the main agent and its forks call. The server finds its session by the parent `claude` process recorded by the SessionStart hook, then by the host's session env variable, else `NO_SESSION`; it never caches the answer.
2. **Hooks** (`plugin/hooks/hooks.json` → `rucher hook <event>` → `packages/carnet/src/hook/`): session start and end, prompt submit, Stop/StopFailure, Pre/PostToolUse, SubagentStart/Stop. They record sessions, the main turn, fork pairing and run the guard. A hook never blocks a Claude Code session on its own error.
3. **The CLI** (`rucher ws`, `sessions`, `notes`, `new`/`resume`/`fork`): workspace and session management, launches.

Views (status pane, status line, `agent_report`) are computed from the database, never maintained by the model.

`statusView` (`packages/carnet/src/status/view.ts`, facade `carnet.status.view({ session | all, kind })`) is the one model behind them: plain data (`{ at, workspace, sessions, kinds }`, each session with its agents, the ordered `waiting`, `blocked`, `running`, the Main line, turn and notes), facts only, with the waiting order and rank computed there. Every string (emoji, action wording, `2 findings (1 blocking)`) is built by the renderers: `status/render.ts`, `status/line.ts`, the CLI's `status` command, `agent_list` and the `agent_report` header. It is meant as the base of a server's state snapshot.

The `changes` table (`packages/carnet/src/changes.ts`, `db/changes-schema.ts`, since schema v22) is the feed beside it: one row per insert, update or delete of a session, agent, workflow run (since v23), Main line, journal event, reference, note (its repos and citations count as note updates), question or finding, with `seq`, `at`, `workspace`, `session`, `entity`, `id`, `op` and a minimal payload (`status` for agents, `status` and `step` for workflow runs, `type` for events). SQL triggers write it, like the search index, so no write site knows about it; a child deleted with its parent (questions with their agent, repos with their note) leaves only the parent's delete. Reads: `carnet.changes.since(seq, limit)` and `lastSeq()` for one workspace, `store.changesSince` for all. `rucher status --watch` repaints only when its workspace's last seq or the clock minute changed, or on a key or a resize.

## Search

`rucher find` reads an FTS5 index in Carnet (`search_docs` holds the text, `search_index` is its external-content FTS table, `search_sources` the read offsets of files; `packages/carnet/src/search.ts`, `db/search-schema.ts`). Carnet rows (sessions, agents, notes, questions, findings, journal notes) reach it through SQL triggers, so no write site knows about search. Files are read by code: agent reports when their mtime changes, and the host transcript incrementally from its last offset (`LaunchHost.readTranscript`), at Stop and SessionEnd and by `find` itself within a byte budget. The index has no foreign keys, so it can never make a Carnet write fail; a session delete trigger cleans it. The workspace of a hit is resolved at query time through `sessions` or `notes`, so workspace renames and merges need no index update. `sessions.summary` exists for a later model-written summary and is indexed; nothing writes it yet, and `find` computes each session's recap when it shows it.

## Hosts

Claude Code specifics (payload parsing, session ids, transcript paths, settings rendering) are isolated in `packages/carnet/src/hosts/`. `sessions.host` and workspace `hosts` (an older `backends` key is still read) are keyed by host id (`claude-code`).

## Agents

- An agent row has an integer id; a name lookup returns the session's open agent of that name, else its latest closed one, so a reused name keeps the history. It has a kind, a status (the human's next action), an optional worktree, sandbox, report path and `blocked_on`.
- **Pairing:** `agent_start` registers the agent; the PreToolUse hook on the `Agent` call marks the launch, and SubagentStart pairs the Claude Code subagent id (`host_agent_id`) with the agent named in the call. Names come from the subagent's metadata file (`<session>/subagents/agent-<id>.meta.json` beside the main transcript), readable from its start. The oldest unpaired running agent is only a fallback: the PreToolUse guard re-pairs by name at the subagent's first guarded call, and SubagentStart gives a guessed pairing between siblings no contract.
- **Guard:** PreToolUse hooks check each agent's own calls against its kind (`packages/carnet/src/guard.ts`, `launch.ts`, `shell.ts`): file-tool paths, `git commit/push/stash`, and the main agent's launches (no built-in `Plan` subagent, a launch must fit the named agent's kind). The row is read on every call, so a promotion changes the fence at once. Table in `docs/agents.md`.
- **Reports:** forks write in their scratchpad; `agent_done` copies the report into `<run directory>/reports/<name>-<id>.md`, and Carnet appends questions, findings, answers and decisions. A promoted agent's previous report is kept as `<name>-<id>.<kind>.md`.
- **Kinds** come from a registry (`packages/carnet/src/kind-registry.ts`): the built-ins generated from `docs/kinds/*.md` into `prompt/kinds.ts`, then the user's and the workspace's `kinds/*.md`, with the zod schemas in `@rucher/protocol` (`src/kinds.ts`). `agents.kind_def` keeps the resolved definition (contract included) from start and each promotion, never null since schema v20. Behaviour reads that snapshot: access and launch in `agents.ts` and `guard.ts`, the end in `end-steps.ts` (deliverable, gestures, statuses, applicable `then`, finding routes) and `next-steps.ts` (the `Next:` text of `agent_report`, from the gesture and the `then` options).
- **Workflows** (`docs/workflows.md`) chain kinds: `workflow-registry.ts` loads and checks them against the kinds, `workflow_runs` (schema v21) keeps each run's snapshot, step, current agent, loop rounds and status, and `agents.workflow_run`/`step_index` tie an agent to its step. `workflow-steps.ts` derives an agent's place in its run; that place only reorders and trims the `then` options (`ThenContext.first`/`drop` in `end-steps.ts`), so a run adds no state to statuses or gestures. `agent_start` (a workflow name, `from`, `workflow_run`) and `agent_promote` move a run, a triage round in a loop keeps the reviewer `blocked_on` its target, and closing a run's agent ends it (`endRunsOf` in `workflow-runs.ts`).

## Configuration

- `packages/carnet/src/config/`: one zod schema flattened to dotted keys, and one pure resolver stacking defaults, global, workspace and launch, last write winning per key (`docs/config.md`). The resolver gets profiles through a lookup function, so it never reads files.
- Layered definitions (built-in, then user, then workspace, with `extends`) go through one loader, `packages/carnet/src/layers.ts`, over markdown files whose YAML frontmatter `frontmatter.ts` parses. Autonomy profiles, kinds and workflows use it (`config/profiles.ts`, `kind-registry.ts`, `workflow-registry.ts`). Kinds turn on its `fallback` (an invalid definition gives way to the valid one below) and `checkAll` (checks between definitions, rerun until every one left holds).

## Generated files

`pnpm run build` generates the plugin's `rucher` skill and core rules from `docs/workflow.md`, the `start` skill (`docs/kinds/README.md`), the `next` skill and one cold agent per built-in kind from `docs/kinds/`, and the next-action texts (`prompt/next-actions.ts`, keyed by gesture, `then` step and universal) from `docs/actions/`, and the built-in workflows (`prompt/workflows.ts`, each file's source kept whole and parsed by Carnet) from `docs/workflows/`. Tests fail when they drift. Edit the docs, never the generated files (`CONTRIBUTING.md`).

## Status line

Claude Code mods cannot open SQLite, so Carnet rewrites a one-line status file per session on every change, read by `rucher statusline` and the plugin's mod.
