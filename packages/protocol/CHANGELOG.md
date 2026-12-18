# @rucher/protocol

## 0.3.0

### Minor Changes

- b49cbf3: An agent whose environment stops it ends with `agent_done` blocked, giving the cause on one line and what it tried, instead of working around it. It waits in "Waiting on you" as blocked with its cause, not finished, and `agent_step answered` sends it back to work. Schema v30 adds the `blocked` status and the `blocked_cause` column; the protocol's agent view gains `blockedCause`.
- 9c70ee8: The Rucher server runs the Claude Code its Agent SDK bundles by default; `RUCHER_CLAUDE_PATH` still runs another binary, and without the bundled one (`--omit=optional`) the server falls back to `claude` on the `PATH`. A Claude Code older than the version the SDK bundles, or of unreadable version, no longer refuses the start: `rucher server start`, `rucher server status` and the server log print a warning with the version found, the one expected and the fix. Only a missing binary refuses (`CLAUDE_CODE_MISSING`). Breaking change: the `CLAUDE_CODE_TOO_OLD` error code is removed, and the `server.status` result gains a `harness` object (`id`, `path`, `version`, `minimum`, `source`, `warning`). The Agent SDK dependency moves from an exact pin to `^0.3.345`.
- dfa1998: Breaking change. `CLAUDE_CODE_HARNESS` is removed from `@rucher/carnet` with no alias: import `DEFAULT_HARNESS`, new in `@rucher/protocol`, instead. The value stays `claude-code`.
- adf7647: Breaking change. A worktree agent's `deliver` (`{ level, target }`, per kind, per config level or at launch) says how its work lands: kept in its worktree, applied, committed on the main checkout, or committed on its own branch and pushed with a PR the main opens with `gh` after asking. It replaces `apply.target` and `apply.commit`, which are refused with no alias. The `bot` profile delivers by PR, and a profile chosen at a level now replaces the one below it whole. `rucher sessions clean` keeps an own branch until its PR is recorded, even with `--force`.
- 01681cd: Breaking change. The `cursor` harness is renamed `grok-build`, with no alias: `cursor` is refused in config, profiles and launch options. Schema v28 rewrites it in agents, sessions, saved profiles and workflow run snapshots, and a 0.5 `hosts` or `backends` key named `cursor` is read as `grok-build`.
- f7dc737: Breaking change. The `server.status` result lists `sessions` as `{ id, name }` objects instead of id strings, and `rucher server status` prints each session's name, or its id when it has none. The server now sends the Agent SDK its settings at initialize, which removes the settings deprecation warning at each start. `rucher config show` prints a `run.<kind>` key that sets only a model as `<model> (harness from the level below)` instead of `undefined/<model>`.
- 01681cd: Breaking change. Carnet notes are removed: the `note_*` tools, `rucher notes`, their injection at session start, `dream`, the `notes` attachment and the Learnings note kinds are gone, with no alias. Schema v29 deletes every note without export: run `rucher notes --md` on 0.6.0-beta.1 or earlier before upgrading to keep them, and move what is worth keeping into instruction files. A config with `decide.decisions.dream` no longer validates. `rucher ws drop --purge` now deletes only the run directory.
- adf7647: Breaking changes. Rucher is split into data, logic, text, harness and MCP packages: `@rucher/carnet` is data only, its `./mcp` export and wording helpers are gone, and `RucherError` in `@rucher/protocol` replaces `CarnetError`. The plugin now ships inside the CLI and `rucher` injects it with the MCP server (named `rucher`) into every launch: the marketplace, `.mcp.json` and the `rucher@rucher` and `rucher-beta@rucher` plugins are retired, so uninstall them. Vocabulary: harness `claude-code`, interface `claude-code` or `rucher`, mode `interactive` or `server`; schema v27 renames the session columns, and a workspace's `hosts` or `backends` key is rewritten once under `harnesses`. `rucher serve`, `--backend` and the plugin version lag line are removed with no alias. A second `rucher resume` of a session another launch holds is refused (`ATTACHED`).
- adf7647: Preview of the Rucher server: `rucher server start`, `status`, `stop` and `chat`, and `rucher new --interface rucher`, run a session's main agent in a background daemon through the Claude Agent SDK, with the Carnet tools served over HTTP on a per-session token, permissions sent to every client, and the session attached to the server. Runs the Claude Code its Agent SDK bundles. Protocol: `server.release` and the `end` runner event are removed, `StartOpts.mcp` is `{ url, token }`, and the server methods and events are final for this step.
- b49cbf3: A workflow step takes `mode: fork | cold`, like its `run`, at the same level as `--fork` and `--cold`, which still win. A step's fork is always a fork of the main, so its `run` may only name the main's harness and model. `rucher workflows check` refuses `mode: fork` on a `via: promote` step; `mode: cold` there continues the agent cold.
- b49cbf3: Breaking change. A workflow that masks another under the same name, or names it in `extends`, merges its `steps` by index: each step merges over the inherited step at the same index, and a step past the inherited list is appended. A step's `run` and `loop` are replaced whole, and a step that names another kind replaces the inherited step. Before, the child's `steps` replaced the inherited list whole.

## 0.3.0-beta.3

### Minor Changes

- 9c70ee8: The Rucher server runs the Claude Code its Agent SDK bundles by default; `RUCHER_CLAUDE_PATH` still runs another binary, and without the bundled one (`--omit=optional`) the server falls back to `claude` on the `PATH`. A Claude Code older than the version the SDK bundles, or of unreadable version, no longer refuses the start: `rucher server start`, `rucher server status` and the server log print a warning with the version found, the one expected and the fix. Only a missing binary refuses (`CLAUDE_CODE_MISSING`). Breaking change: the `CLAUDE_CODE_TOO_OLD` error code is removed, and the `server.status` result gains a `harness` object (`id`, `path`, `version`, `minimum`, `source`, `warning`). The Agent SDK dependency moves from an exact pin to `^0.3.345`.

## 0.3.0-beta.2

### Minor Changes

- f7dc737: Breaking change. The `server.status` result lists `sessions` as `{ id, name }` objects instead of id strings, and `rucher server status` prints each session's name, or its id when it has none. The server now sends the Agent SDK its settings at initialize, which removes the settings deprecation warning at each start. `rucher config show` prints a `run.<kind>` key that sets only a model as `<model> (harness from the level below)` instead of `undefined/<model>`.

## 0.3.0-beta.1

### Minor Changes

- b49cbf3: An agent whose environment stops it ends with `agent_done` blocked, giving the cause on one line and what it tried, instead of working around it. It waits in "Waiting on you" as blocked with its cause, not finished, and `agent_step answered` sends it back to work. Schema v30 adds the `blocked` status and the `blocked_cause` column; the protocol's agent view gains `blockedCause`.
- dfa1998: Breaking change. `CLAUDE_CODE_HARNESS` is removed from `@rucher/carnet` with no alias: import `DEFAULT_HARNESS`, new in `@rucher/protocol`, instead. The value stays `claude-code`.
- 01681cd: Breaking change. The `cursor` harness is renamed `grok-build`, with no alias: `cursor` is refused in config, profiles and launch options. Schema v28 rewrites it in agents, sessions, saved profiles and workflow run snapshots, and a 0.5 `hosts` or `backends` key named `cursor` is read as `grok-build`.
- 01681cd: Breaking change. Carnet notes are removed: the `note_*` tools, `rucher notes`, their injection at session start, `dream`, the `notes` attachment and the Learnings note kinds are gone, with no alias. Schema v29 deletes every note without export: run `rucher notes --md` on 0.6.0-beta.1 or earlier before upgrading to keep them, and move what is worth keeping into instruction files. A config with `decide.decisions.dream` no longer validates. `rucher ws drop --purge` now deletes only the run directory.
- b49cbf3: A workflow step takes `mode: fork | cold`, like its `run`, at the same level as `--fork` and `--cold`, which still win. A step's fork is always a fork of the main, so its `run` may only name the main's harness and model. `rucher workflows check` refuses `mode: fork` on a `via: promote` step; `mode: cold` there continues the agent cold.
- b49cbf3: Breaking change. A workflow that masks another under the same name, or names it in `extends`, merges its `steps` by index: each step merges over the inherited step at the same index, and a step past the inherited list is appended. A step's `run` and `loop` are replaced whole, and a step that names another kind replaces the inherited step. Before, the child's `steps` replaced the inherited list whole.

## 0.3.0-beta.0

### Minor Changes

- adf7647: Breaking change. A worktree agent's `deliver` (`{ level, target }`, per kind, per config level or at launch) says how its work lands: kept in its worktree, applied, committed on the main checkout, or committed on its own branch and pushed with a PR the main opens with `gh` after asking. It replaces `apply.target` and `apply.commit`, which are refused with no alias. The `bot` profile delivers by PR, and a profile chosen at a level now replaces the one below it whole. `rucher sessions clean` keeps an own branch until its PR is recorded, even with `--force`.
- adf7647: Breaking changes. Rucher is split into data, logic, text, harness and MCP packages: `@rucher/carnet` is data only, its `./mcp` export and wording helpers are gone, and `RucherError` in `@rucher/protocol` replaces `CarnetError`. The plugin now ships inside the CLI and `rucher` injects it with the MCP server (named `rucher`) into every launch: the marketplace, `.mcp.json` and the `rucher@rucher` and `rucher-beta@rucher` plugins are retired, so uninstall them. Vocabulary: harness `claude-code`, interface `claude-code` or `rucher`, mode `interactive` or `server`; schema v27 renames the session columns, and a workspace's `hosts` or `backends` key is rewritten once under `harnesses`. `rucher serve`, `--backend` and the plugin version lag line are removed with no alias. A second `rucher resume` of a session another launch holds is refused (`ATTACHED`).
- adf7647: Preview of the Rucher server: `rucher server start`, `status`, `stop` and `chat`, and `rucher new --interface rucher`, run a session's main agent in a background daemon through the Claude Agent SDK, with the Carnet tools served over HTTP on a per-session token, permissions sent to every client, and the session attached to the server. Needs Claude Code 2.1.345 or later. Protocol: `server.release` and the `end` runner event are removed, `StartOpts.mcp` is `{ url, token }`, and the server methods and events are final for this step.

## 0.2.0

### Minor Changes

- bb1f512: Kind and workflow definitions are part of the protocol: `KindDefinitionSchema`, `WorkflowDefinitionSchema`, their fields, deliverables, gestures, `then` steps with `parseThen`, and the `RunPair` schema with `BACKEND_IDS`. Draft methods `discussion.open`, `discussion.list` and `discussion.propose`, a draft `discussion.changed` event, and a `thread` chat target hold discussion threads.

## 0.2.0-beta.0

### Minor Changes

- bb1f512: Kind and workflow definitions are part of the protocol: `KindDefinitionSchema`, `WorkflowDefinitionSchema`, their fields, deliverables, gestures, `then` steps with `parseThen`, and the `RunPair` schema with `BACKEND_IDS`. Draft methods `discussion.open`, `discussion.list` and `discussion.propose`, a draft `discussion.changed` event, and a `thread` chat target hold discussion threads.

## 0.1.0

### Minor Changes

- 81d5b5f: First release of `@rucher/protocol`, the protocol between Rucher clients and the Rucher server: JSON-RPC 2.0 over newline-delimited JSON with a line length limit, a registry of methods and events (final or draft), a client with `connectOrSpawn` that starts the server when none answers, and test fixtures. The root entry runs in browsers; socket transports are in `@rucher/protocol/node`.
