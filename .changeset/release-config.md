---
'@rucher/carnet': minor
'@rucher/cli': minor
---

A global configuration file, `~/.config/rucher/config.json` (`rucher config path`), sets the run (backend and model, per kind with `run.kinds`), autonomy and decider keys; a workspace can set the same keys in `workspace.json`. Each level applies its autonomy profile, then its own keys, the last one winning. Autonomy profiles are markdown files with a YAML frontmatter in `~/.config/rucher/profiles/` or the workspace's `profiles/`, and can extend each other: `rucher profiles list|show|check` lists, resolves and checks them, and `rucher config show|check` shows the resolved configuration and its problems. Cold agents take their model from the configuration. A workspace whose configuration is invalid still loads: the problem is shown at session start and by `rucher config check`, and only cold agent launches are refused (`CONFIG_INVALID`). Durations take `m` for minutes.
