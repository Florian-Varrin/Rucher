# Pitfalls

Traps met while building Rucher. Each one says what goes wrong and what to do.

## SQLite and migrations

- **CHECK constraints need a rebuild.** `agents.status`, `agents.context` and `review_findings.severity` have CHECKs (`packages/carnet/src/db/schema.ts`): a new value there needs a table-rebuild migration. Kinds, finding decisions and event types are checked in code only.
- **Several sessions migrate at once** after an install, from their hooks: migrations run under `BEGIN IMMEDIATE` with the version re-read inside.
- **Migrations run on the first `rucher` call of any kind**, even completion. A data fix they need must land before the install.
- **A migration that must refuse some rows needs a check before the SQL**: a NOT NULL rebuild alone fails with an unhelpful constraint error.
- **WAL:** copying only `carnet.db` can miss recent data. Back up with `VACUUM INTO`.
- **A table rebuild keeps foreign keys that reference it by name valid**, since the parent is resolved when the child is checked.
- **`RENAME COLUMN` follows partial unique indexes and their WHERE clause**; only the index names stay.
- **NULLs are distinct in UNIQUE**: unique names among NULL keys need a second partial unique index.
- **Path prefix rewrites in SQL** compare `substr(col, 1, len + 1)` with the prefix plus a slash, not `LIKE`: home paths can hold `_` or `%`, and `shop` is a prefix of `shop-web`.
- **A table rebuild drops its triggers**: a migration that rebuilds `sessions`, `agents`, `agent_questions`, `review_findings` or `events` runs `SEARCH_TRIGGERS` and `changeTriggers` again on a frozen copy of the change sources it rebuilt (also for `workflow_runs` and `discussions`), or search and the changes feed stop following that table (tests check every trigger exists at the latest version). The change triggers name no column, so an `ADD COLUMN` needs nothing.
- **An upsert into `search_docs` uses `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`**: REPLACE deletes without firing delete triggers, which leaves the FTS index out of sync.
- **A migration never imports generated or living code**: its SQL must stay what it was when it shipped. Migration 20 embeds the built-in kinds as frozen literals (`db/v20-kind-defs.ts`), not `prompt/kinds.ts`. Migrations 22 and 23 run `changeTriggers(V22_CHANGE_SOURCES)` (`db/v22-change-sources.ts`), pinned by a hash of their SQL in `schema-v22.test.ts`; a table joining the feed later gets its own migration that installs only its triggers, as v26 did for `discussions`.
- **`references` is an SQL keyword** (`REFERENCES`): the reference documents table is `reference_docs`.
- **`node:sqlite` `.all()`** returns `Record<string, SQLOutputValue>[]`: cast through `unknown` to row types.
- **Never `BEGIN` by hand**: a nested `BEGIN` fails. Use `transaction` (`db/transaction.ts`), which joins an open transaction through a savepoint. A file written inside an action (report sections, sandbox removal) is not rolled back: actions write files last, or only files a retry rewrites the same (the reports folder, a promotion's kept report).
- **A read never writes**: no publish, no session touch or row, no status line refresh. Each MCP tool declares `access`; `read-purity.test.ts` (core and cli) checks `total_changes()` is unchanged across every read tool and `rucher status`, `report`, `log`. A new read tool must be added there.
- **A new Carnet table or data module updates two lists**: the exact table list of `core/tests/db.test.ts` and `LOW_LEVEL` in `core/tests/actions.test.ts`.
- **A migration test at an old version compares trigger names without the newer tables'**: `CHANGE_TRIGGER_NAMES` follows the latest schema, so `schema-v26` and `schema-v27` drop the `launch_proposals_` ones.

## Agents and reports

- **A name lookup returns the open agent, else the latest closed one**: closed agents keep their history under a reused name, so every write goes by agent id.
- **Report and worktree paths are absolute** (`agents.report_path`, `agents.worktree`, `events.link`): any run-directory move must rewrite them, move git trees whole (`findGitTrees` in `@rucher/system`) and run `git worktree repair` from the new path.
- **Reference paths are stored in the run directory's own form** (`reference_docs.path`, `references.ts`). A real path under that directory is mapped back to it. The rename also rewrites `realpath` of the old run directory when that differs, so a row stored before the mapping, or resolved from a physical cwd, still moves.
- **A report family** (`x.md`, `x.plan.md`, `x.research.md`) is renamed as a whole on a merge collision, since the kept paths derive from `report_path`.
- **Report sections end at the next `##` outside code fences**: a fenced example heading must not cut a section.
- **Forks ignore a model override** and always run on the session's model; a per-launch model only applies to cold agents.
- **A resumed fork keeps its pairing but gets no new worktree**: create one before resuming it as implement.
- **Subagents share the main's working directory**: a cold implement agent reaches its worktree by absolute paths and `cd <worktree> &&`, as a fork does; the guard checks writes against the agent's worktree, not the cwd.
- **The harness blocks a fork's Write outside its scratchpad for report files**, so reports are written in the scratchpad and copied by `agent_done`.
- **The `git commit` guard judges the command, not the repo**: it also blocks a commit in a throwaway repo. Make test repos with `git clone` of an existing one, or give a brief that needs no commit.
- **A flag kept on the agent row across a server restart** (`deferred`) is cleared on every other path: close, `closeSession`, `stopRunningAgents` with any other note.
- **A reboot clears `/tmp`**, scratchpads and any worktree there: Rucher puts agent worktrees under `<run directory>/worktrees/<session>/`, never in `/tmp`.
- **The SDK-reported model never replaces a known one** (`keepModel` in `carnet/src/observed-run.ts`): `resolveRun` checks a fork's or a promotion's run against its parent's as given, so an alias (`opus`) overwritten with the full id the harness reports would refuse it with `RUN_FIXED`. Only what runs replaces a model: the Agent call of a cold agent, and an interactive main's SessionStart on `startup` or `resume` (a `--model` switch), which can turn a `rucher new --model` alias into the full id. The reverse holds in the server: a session or agent created without a model is pinned to the one the SDK reports at start (`sessions.model`, `agents.model`), so resumes and the main's forks reuse it instead of following the harness default.

## Claude Code behaviour

- **Hooks load every workspace to find their own**, and a hook error is swallowed, which opens the fork guard: loading a workspace must never throw on a config key (it is ignored and recorded), and one unreadable `workspace.json` is skipped, never fatal to the list. A workspace named by `RUCHER_WS` or `--ws` that cannot be opened still denies a fork with no row; if the session was never recorded, `EnterPlanMode` and the built-in `Plan` launch are denied too.
- **An old marketplace install would load the hooks twice**: the run directory's `.claude/settings.json` sets `enabledPlugins` `rucher@rucher` and `rucher-beta@rucher` to false; a session started outside the run directory with that install still runs its hooks.
- **Stop and StopFailure fire at the end of every main turn**, text-only turns included, to the same command (`hook_event_name` tells them apart).
- **A compaction fires SessionStart with source `compact` inside a running turn**: a turn reset at SessionStart must skip it.
- **Claude Code writes a transcript only at the first message**: a session closed before it has a Carnet row but nothing to resume.
- **Continuing a conversation under a new id** writes `continued-in` in the old transcript and `derived-from` in the new; Carnet merges the parent into the new id.
- **PreToolUse cannot tell the main agent from a subagent by matcher**; inside subagents the payload carries `agent_id` and `agent_type`, which find the Carnet agent through `host_agent_id`.
- **Kind confusion with a built-in subagent type happens before any skill body loads**: only descriptions, MCP instructions and core rules steer it; the PreToolUse deny on `Agent` is the backstop.
- **Scratchpads sit under `/tmp/claude-<uid>` on Linux whatever `TMPDIR` says**, and macOS `/tmp` is `/private/tmp`: the guard compares real paths across all known roots.
- **Pattern guards on Bash judge text, not effects**: quotes, comments and heredocs must be parsed as text; git global options (`-C`, `-c`) must be matched.
- **Plugin skill names follow their folder under `skills/`**, read one level deep (`skills/start` gives `rucher:start`).
- **Hook payloads carry the run, an Agent call ignores part of it**: SessionStart may carry `model`; PreToolUse, PostToolUse and the stop hooks carry `effort.level`, the caller's (a subagent's in its own calls). An Agent call's `model` and `effort` are ignored for `subagent_type: fork`, which runs at the main's.
- **A plugin cannot set the classic status line**; a mod pins one line per plugin, prefixed with the plugin name.
- **MCP server `instructions` are cut at 4096 characters** (tested in `packages/carnet`).
- **The MCP tool definitions are capped at 17,000 bytes** (`mcp-budget.test.ts`) and sit just under it: a longer tool description needs a trim elsewhere.
- **Encoded Claude project folder names are prefixes of each other**: locate them by exact encoding, never by prefix glob.
- **An interactive MCP call carries no caller identity**: a fork and the main are the same to a tool; tell them apart by the call's own semantics (a progress `agent_update` with `running` is a fork's).
- **`getSessionMessages` drops some meta records**: peer hand-backs (`origin.kind: 'peer'`, `<agent-message from=…>`) carry `isMeta: true`, so the SDK leaves them out and the history puts them back from the transcript (`withTranscriptEvents`, `harness-claude-code/src/sdk/history.ts`); classify hand-backs before any "drop meta" rule. It also returns `origin`, `is_meta`, `isCompactSummary` and `timestamp` that `SessionMessage` does not type; a compact summary has `isMeta: false`.
- **A message read during a turn is no `user` row in the transcript**: Claude Code records a `queued_command` attachment whose `source_uuid` is the uuid it was sent with, and whose own `uuid` differs. `getSessionMessages` gives it as a user message under `source_uuid` (checked with Claude Code 2.1.355 and SDK 0.3.345, 2026-12-22), so parent chains and timestamps read from the file must map one to the other (`harness-claude-code/src/sdk/history.ts`). Prompts merged into one turn are one row under the last one's uuid.
- **`getSessionMessages` stops at the last compaction**: every `compact_boundary` has `parentUuid: null` and a `logicalParentUuid` into the previous segment, so the older part is walked from the transcript (`olderSegments`) and cached per file.
- **A compaction's messages come in a set order**: `system/status` with `compacting`, then a null status with `compact_result`, a second `init`, and `compact_boundary`, whose `uuid` is the transcript row's (a manual `/compact` checked live, 2026-12-22; automatic and failed ones are not). A new `init` is therefore no new conversation.
- **A transcript holds one record per content block**: a textless assistant record is thinking or a tool call, not empty.
- **The 5.5 models default to `display: omitted` for thinking**: without `showThinkingSummaries` the reasoning text arrives empty.
- **Claude Code refuses to resume a session it still runs in the background** ("running in the background … claude attach"). `rucher resume` checks `claude agents --json` first and attaches instead; a launch that never ran must not go through `finishLaunch`, which marks the session ended.

## CLI and tests

- **Tests must isolate every real location**: temporary `RUCHER_HOME` and `CLAUDE_CONFIG_DIR`, and strip inherited `RUCHER_*` variables, or they read the real Claude projects folder or pick the running session's workspace.
- **Tests leak temporary folders unless they land under the run's root**: a day of runs exhausts the inodes of a tmpfs `/tmp`. Each package's `test.globalSetup` (`packages/system/tests/temp-root.ts`) points `TMPDIR`, `TMP` and `TEMP` at one `rt-*` folder and removes it after the last test file. Removing a server's folder earlier races it: a stopped server's sockets emit their close, which it logs, a loop turn after `stop()` resolves: wait for the clients' close, or give `startServer` an in-memory `log`. Vitest skips `afterAll` in a file whose tests are all skipped, so the cleanup lives in `globalSetup`, not a setup file. A run killed midway leaves its root. The root's name stays short: macOS caps Unix socket paths at 104 bytes. `vp run` does not pass `TMPDIR` to its tasks, so `TMPDIR=… pnpm run ready` does not move the tests' folders; `pnpm -r test` does.
- **Definitions and `workspace.json` are cached by file stamp** (`mtimeMs`, size, inode): a test that rewrites one with the same size within one clock tick bumps its mtime (`utimesSync`) or reads the old definition.
- **Tests spawning the built binary are slower on CI runners**: they carry their own timeout.
- **citty ignores unknown flags**: a renamed boolean flag silently takes the default path in its old form.
- **Shell completion never sees options typed after the cursor.**
- **`styleText` needs `{ validateStream: false }`**, or Node strips colours itself when stdout is not a TTY.
- **The pane colours lines after truncation**: dimming a token must check it survived the cut.
- **Node warns on stderr when `NO_COLOR` and `FORCE_COLOR` are both set**: binary tests cannot assert exact stderr.
- **Use `pnpm exec vp check --fix`**, not `npx vp`, which does not pick the workspace's Vite+.
- **`npx` and `npm` refuse to run inside the repo** (`devEngines` pins pnpm): the Playwright MCP is a dev dependency of `@rucher/gui`, started with `pnpm --filter @rucher/gui exec playwright-mcp`.
- **Node cannot run the packages' TypeScript sources** (parameter properties are not erasable syntax): the GUI's dev server runs on the built `dist`, so `dev:agent` and `dev:server` build the GUI's dependencies first. The GUI's own `dev/*.ts`, which Node runs as is, must avoid them too.
- **`vp check` neither lints nor type-checks `.vue` files**: `pnpm run check` adds `vue-tsc --noEmit` on `@rucher/gui` (templates included). vue-tsc needs TypeScript's JS API, which TypeScript 7 no longer ships, so the GUI keeps `typescript` 6 and `vue-tsc` `~3.3` (the range Vite+ accepts); pnpm then warns that `@volar/*` wants `typescript <7` where Vite+'s optional `vue-tsc` peer resolves in the other packages. The GUI's own `vp` is therefore a Vite+ bound to TypeScript 6, whose `vp pack` finds no tsgo: build other packages through the root's (`pnpm --workspace-root exec vp run …`), as `dev:agent` does.
- **The status view leaves out a session with no agent and no Main line**: a server session that only waits on a permission shows in `state.snapshot`'s `runners`, not in its workspace's `sessions`.
- **The formatter rewrites YAML frontmatter quotes in Markdown**: generated skills must quote values in its style or the drift test fails. Generated TypeScript is laid out the formatter's way too (`renderBuiltInKinds`).
- **`packages/cli/scripts/` run while the packages build** (`pnpm run build`), before any `dist/` exists: they import other packages' sources by relative path, never `@rucher/carnet` or `@rucher/protocol`.
- **Lint flags a `then` key** (`unicorn/no-thenable`): the rule is off, since `then` is a field of kind definitions.
- **The dependency rule only sees imports it can resolve**: `eslint-plugin-import` needs the TypeScript resolver with the `development` condition, since the packages have no `main`; an unresolved package import passes the lint, and only the missing `dependencies` entry (a type error) catches it. Oxlint reserves the plugin names `import` and `import-x`, hence the `import-js` alias.
- **Both lint rules also flag a dynamic `import()`**: `no-restricted-paths` and oxlint's `no-restricted-imports` cannot allow `import()` while banning a static import. The CLI's "`@rucher/server` only through `import()`" is a test instead (`cli/tests/server-import.test.ts`), and `server` stays in the CLI's `ALLOWED_IMPORTS`.
- **`cli/tests/launch-golden.test.ts` snapshots the full core rules and the prompt version**: a rule change in `docs/workflow.md` needs `vp test run tests/launch-golden.test.ts -u` in `packages/cli`.
- **`carnet/tests/schema-migrate.test.ts` opens the database in a child Node**, which resolves `@rucher/protocol` to its `dist`: after a protocol change it fails until `pnpm run build`.
- **`vp check` misses a changed result shape in tests that use `toMatchObject`**: grep an action's callers before changing what it returns.
- **A protocol test that needs a method with no param validation uses a draft meant to stay one** (`plan.show`): a draft that goes final breaks it.
- **A required field added to a final result breaks a newer client on an older server** of the same protocol version: `client.ts` checks results with `safeParse`. A new result field is optional, or comes with a version bump.
- **The server lives in the CLI, not in the desktop app**: the GUI restarts a server by spawning the installed `rucher`, so it checks `rucher version --json` first. A CLI older than the app is warned about, never restarted into; one too old to know `version` counts as older. A server of another protocol is reached through a probe connection that initializes with the server's own protocol version (status, stop), in the CLI too: `server.stop` and its result must keep their shape across protocols, or an updated CLI cannot stop the old server. Closing the app's window only hides it, so "reopen the app" changes nothing: the app polls the CLI instead.
- **Hand-written protocol fixtures can drift from the live data**: a server test that replays a fixture's request against the live handler catches it (`server/tests/launch-proposal.test.ts`).
- **The GUI mock's scripted turn ends on its last step**: a step added after `chat.message` makes a test that checks idle right after the reply racy; wait for idle.
- **pnpm's release-age gate silently writes `minimumReleaseAgeExclude`** into `pnpm-workspace.yaml` for a dependency newer than the gate: pick an older version instead of keeping the entry.
- **The Playwright MCP's file roots are the Claude Code session's roots**, the run directory in a Rucher session: a screenshot with no path lands in that root's `.playwright-mcp/`, and a path outside it (scratchpad, worktree) is refused. Give `.playwright-mcp/<name>.png` and move the file afterwards.

- **A PID is recycled**: compare its start stamp (`processStart`) too, as `holderAlive` does; a bare `processAlive` takes a new process for the old holder.
- **A private package's build must not see its tests**: core's and mcp's tests import the harness sources by relative path, and a pack whose tsconfig includes `tests/` emits `.d.ts` files next to those sources. Their packs use `tsconfig.build.json` (`src` only).
- **The harness registry starts empty but for `rucher`**: a process or test that never calls `registerInterface(claudeCode)` gets `UNKNOWN_INTERFACE`. The CLI does it in `cli.ts`, the tests in their `setup.ts`. A side-effect import does not do it in the bundle: the CLI package is `sideEffects: false`.
- **The server main's MCP identity is its token, not its env**: a main started without the server's token answers `401`; a token outlives nothing, since the server keeps them in memory and revokes each at close.
- **`canUseTool` is only an ask channel**: Claude Code calls it only when its own rules would prompt, never for reads in the working directories, and never under `dontAsk` or `bypassPermissions`. In `auto` a classifier deny never reaches it, and a flag-settings ask rule did not either on the one echo tried. The guard lives in the in-process `PreToolUse` hook, which fires in every mode and wins over `auto`.
- **`decisionReasonType` and `askRuleSource` exist at runtime only**: they are not in the SDK's `CanUseTool` type, so the adapter reads them through a local widened type and `cause` falls back to `mode`.
- **Drop `setMode` from the suggestions before a session allow**: Claude Code adds `setMode(acceptEdits)` to a Bash ask's suggestions, which would change the mode the profile chose.
- **The OS sandbox covers Bash only**, not Edit, Write or NotebookEdit: the file-tool fence stays in the guard.
- **`failIfUnavailable` is true when `sandbox.enabled` is set, and still does not stop a broken sandbox**: on Ubuntu with `apparmor_restrict_unprivileged_userns=1`, `bwrap` and `socat` are on the PATH but every sandboxed command fails in `apply-seccomp`. The `writeFence` probe also runs `unshare --user --map-root-user true`.
- **A bare `allowedTools` entry shadows `canUseTool`** (`CLAUDE_SDK_CAN_USE_TOOL_SHADOWED`): allow rules go in the flag `settings.permissions.allow`. Inline `settings` and `sandbox` also want `settingsDelivery` set (`initialize` or `argv`).
- **Live SDK tests need the user's login**: under a temporary `CLAUDE_CONFIG_DIR` Claude Code answers each turn with the assistant message `Not logged in · Please run /login` and a failed turn end, not an error, so a live assertion fails on content or waits for its timeout.
- **The Agent SDK spawns the path it is given**: a bare `claude` is resolved on the `PATH` first (`packages/harness-claude-code/src/sdk/claude-binary.ts`), and the SDK's own platform binaries are kept out by `ignoredOptionalDependencies` in `pnpm-workspace.yaml`.
- **A turn read from the feed is the state at poll time**: the relay derives `turn.changed` from the session row when it polls. The server polls right after its own writes; a turn written by another process that starts and ends between two polls shows no change.
- **A process that starts sessions must drop its launcher's session variables** (`withoutSessionEnv`, `packages/core/src/session-env.ts`): a server started from a Claude Code session inherits `RUCHER_SESSION_ID`, `CLAUDE_CODE_SESSION_ID` and the like, which would leak into its mains.
- **`result.usage` is not the context size**: in streaming-input sessions the Agent SDK's `SDKResultMessage.usage` sums the turn's main-loop API calls (`total_cost_usd` and `modelUsage` are the cumulative ones), so it overstates the context. The gauge reads `Query.getContextUsage({ detail: 'summary' })` instead, before the turn's end is forwarded, since the server may close a finished agent's runner on `turn-end`.
- **The CLI imports `@rucher/server` only dynamically**: a static import would load the Agent SDK in every hook and MCP process (`packages/cli/tests/server-command.test.ts` checks it).

## Desktop shell and GUI

- **WebKit (the Tauri webview on macOS and Linux) has no `overflow-anchor`**: a chunk of history prepended to the thread would move the reader, so `chat/paging.ts` adds the shift of the first visible row to `scrollTop` by hand.
- **Tauri v2 `Channel::send` still succeeds after a page reload**: a failed send cannot detect a reloaded webview, so the relay closes the old page's connections on `PageLoadEvent::Started` (`src-tauri/src/lib.rs`). On Linux (webkitgtk) that event fires on WebKit's `Committed`, on the main thread: before the new page's scripts, after the old page's last IPC calls.
- **Tauri async commands run concurrently**, and concurrent invokes may reach Rust out of order: relay sends go through one queue (`platform/tauri.ts`) to keep the line order.
- **`tokio::fs::File::write_all` returning does not mean the data is in the file**: `flush()` before handing the file to another process, or it may read it empty.
- **`<dialog>.showModal()` does not focus a disabled button**: refocus the recommended choice once the busy flag clears.
- **Ctrl+X in a textarea is the OS cut**: a chord on it swallows the cut, as the composer's Ctrl+X Ctrl+E still does (`chat/Chat.vue`); editor chords need a key the text field does not use. In vim's normal mode Ctrl+X is vim's decrement, so the chord only works in insert mode.
- **The vim plugin sees keys before CodeMirror's keymaps**: a key the composer must decide on in every mode (Esc) goes in a `Prec.highest` DOM handler, ahead of `vim()` (`chat/Composer.vue`). The composer is a contenteditable `div`, not a `textarea`: code that recognizes a text field by tag name misses it.
- **codemirror-vim hides the native selection and draws nothing itself**: `vim()` makes `::selection` transparent and relies on `drawSelection()` for the selection layer, which a hand-built extension list lacks, so `v`/`V`/Ctrl+V selected invisibly (`chat/Composer.vue` adds `drawSelection()` and styles `.cm-selectionBackground`, with a selector as specific as the base theme's `.cm-focused > .cm-scroller > .cm-selectionLayer` one, which wins otherwise). Blockwise visual also needs `EditorState.allowMultipleSelections`, or the state collapses its ranges to one line.

## Git and releases

- The `.deb` is built on `ubuntu-22.04` so it installs on older glibc; dpkg reads `-` as a revision, so `build-deb` rewrites a beta version to `0.7.0~beta.1`.
- **After a stable release, `master` must be merged back into `develop` and `staging`**, or staging keeps cutting betas of the released version; `release-guard.sh` fails on it. The production run does it (`back-merge.sh`); a conflicting branch, usually `staging`, is left to a human with a notice.
- **pnpm packs a missing `files` entry silently**: the CLI's `plugin/` is a git-ignored copy, so the cli package's own build makes it (`vp pack` then `copy-plugin.ts`), since the publish jobs build that package alone; `pack-guard.sh` fails the publish when the packed plugin is missing or of another version. 0.6.0-beta.0 shipped without it.
- **The release guard matches changesets by file name** against those a stable release consumed: never reuse a name a past release shipped.
- **`verify.yml` runs only on `develop` pushes and pull requests**: another pushed branch gets no CI without a pull request.
- **Check the current branch before applying or committing**: after a release the checkout may be left on `staging`.
- **Two forks reformatting the same Markdown table conflict on the whole table**: take one side and reapply the other's edits by hand.
- **Merging duplicated commits:** a commit restoring a line to the merge base lets git keep the other side silently; diff the result against the source. `git patch-id` shows whether a conflicted side has anything left to keep.
- **A key handler that consumes Esc calls `preventDefault`**: the global key dispatch (`shell/commands.ts`) skips an event already `defaultPrevented`, so a popover, card or dialog that took Esc is never followed by a second action. The composer lets Tab through by stopping it in a capture listener on its host, since CodeMirror and vim prevent the default of any key they handle.
- **CodeMirror's `defaultKeymap` binds Alt+arrows (move/copy line)**: an editor field must filter them (`withoutAltArrows`), or they swallow the app's Alt+arrow shortcuts. The shared field of the vim-everywhere work must do the same.
- **Key handlers that skip text fields must also skip contenteditable**: `isTyping` (`shell/commands.ts`) covers the CodeMirror fields, whose target is a `div`; a bare `TEXTAREA` or `INPUT` tag test lets a digit typed in a field pick a report option. `closesPanel` ignores an Esc the field already took (`defaultPrevented`).
- **A `domEventHandlers` handler that calls `preventDefault` hides the key from lower-precedence handlers**: CodeMirror stops at a defaultPrevented event, so a `Prec.highest` Esc handler doing it starves vim (stuck modes). `ui/TextEditor.vue` flags the key and prevents the default from a bubble listener on its host instead.
- **The agents' log lags by its quiet window and skips an unseen old session's first change**: `AgentFeed` reads a touched session 100 ms after its last change, so tests with a fast poll wait for the line instead of asserting right after the write. A session that existed before the server started is baselined by `prime` (and a non-`rucher` or archived one at its first quiet read, which swallows that read's changes).
