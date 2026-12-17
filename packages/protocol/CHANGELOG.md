# @rucher/protocol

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
