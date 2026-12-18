---
'@rucher/protocol': minor
'@rucher/cli': patch
---

The Rucher server runs the Claude Code its Agent SDK bundles by default; `RUCHER_CLAUDE_PATH` still runs another binary, and without the bundled one (`--omit=optional`) the server falls back to `claude` on the `PATH`. A Claude Code older than the version the SDK bundles, or of unreadable version, no longer refuses the start: `rucher server start`, `rucher server status` and the server log print a warning with the version found, the one expected and the fix. Only a missing binary refuses (`CLAUDE_CODE_MISSING`). Breaking change: the `CLAUDE_CODE_TOO_OLD` error code is removed, and the `server.status` result gains a `harness` object (`id`, `path`, `version`, `minimum`, `source`, `warning`). The Agent SDK dependency moves from an exact pin to `^0.3.345`.
