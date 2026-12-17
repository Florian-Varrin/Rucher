---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

Breaking changes. Rucher is split into data, logic, text, harness and MCP packages: `@rucher/carnet` is data only, its `./mcp` export and wording helpers are gone, and `RucherError` in `@rucher/protocol` replaces `CarnetError`. The plugin now ships inside the CLI and `rucher` injects it with the MCP server (named `rucher`) into every launch: the marketplace, `.mcp.json` and the `rucher@rucher` and `rucher-beta@rucher` plugins are retired, so uninstall them. Vocabulary: harness `claude-code`, interface `claude-code` or `rucher`, mode `interactive` or `server`; schema v27 renames the session columns, and a workspace's `hosts` or `backends` key is rewritten once under `harnesses`. `rucher serve`, `--backend` and the plugin version lag line are removed with no alias. A second `rucher resume` of a session another launch holds is refused (`ATTACHED`).
