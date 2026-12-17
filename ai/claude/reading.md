# How Claude reads ai/common

- Read `ai/common/README.md` first. Then read the file for the task: `architecture.md` before touching any package, hooks or the plugin; `pitfalls.md` before a migration, a guard change, a hook change or a release step; `conventions.md` before writing code, docs or a commit message.
- Rucher's own vocabulary overlaps with Claude Code's. A Rucher **agent** is a Carnet row with a kind, a Claude Code **subagent** is the process; they are paired by `harness_agent_id`. A Rucher **fork** is a Claude Code fork subagent; a **cold agent** is one of the plugin's agents (`plugins/claude-code/agents/`). The **main agent** is the session's own conversation.
- **Plan** is a Rucher kind, not Claude Code's plan mode or built-in `Plan` subagent, which the guard denies.
- In a Rucher session, the workflow rules come from the plugin's `rucher` skill and the core rules in the system prompt. `docs/workflow.md` is their source: read it when a rule seems to conflict with `ai/common/`.
- `decisions.md` records why: before proposing to undo something that looks odd (no commit kind, guard limited to exact checks, cwd fixed at launch), check there first.
- Facts in `ai/common/` point to code and docs; when one disagrees with the code, the code wins, except against a decision (see `AGENTS.md` §2).
