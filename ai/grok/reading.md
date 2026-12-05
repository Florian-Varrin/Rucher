# How Grok reads ai/common

This folder is for Grok working in Cursor. Rucher's only host today is Claude Code (`overview.md`). A Cursor chat is not a Rucher session: Carnet, the plugin hooks and the `carnet` MCP server do not track it.

- Read `ai/common/README.md` first, then the file that matches the task. `architecture.md` before Carnet, the CLI, hooks or the plugin. `pitfalls.md` before a migration, a guard change, a hook change or a release step. `conventions.md` before writing code, docs or a commit message. `decisions.md` before proposing to undo a choice that looks odd. `open-points.md` before designing something the project already left open.
- Rucher words are not Cursor words. A Rucher **agent** is a Carnet row with a kind. A **fork** sees the Claude Code conversation; a **cold** agent sees only its prompt. The **main agent** is that session's own conversation. A Cursor subagent in this chat is none of those.
- **Plan** is a Rucher kind. It is not Claude Code plan mode and not the built-in `Plan` subagent; the guard denies both (`decisions.md`).
- `docs/workflow.md` is the source of the plugin skill and the core rules. Read it when a workflow rule seems to conflict with `ai/common/`.
- Facts in `ai/common/` point at code and docs. When they disagree, the code wins, except against a recorded decision (`AGENTS.md` §2): report that discrepancy and leave both sides unchanged unless the task is to change the decision.
- `ai/claude/` is another agent's folder: read-only. Do not edit it, and do not comment on it in answers.
- Generated plugin files come from `docs/workflow.md` and `docs/kinds/`. Edit the docs, then `pnpm run build` (`architecture.md`, `conventions.md`).
- Work lands on `develop`. `master` and `staging` are release branches. Only the human commits. A development build uses a temporary `RUCHER_HOME` (`conventions.md`).
- Code entry points are the paths in `architecture.md`. Check them against the tree; do not keep a second copy of that map here.
