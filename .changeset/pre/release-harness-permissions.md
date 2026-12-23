---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

In the Rucher server, Claude Code's own permission system now decides what is asked, in the mode the autonomy profile picks: the new `autonomy.permissions` (`default` or `auto`; `off` and `assist` use `default`, `auto` and `bot` use `auto`). The server's level 1 rules and its forced ask for the main are gone, and so are the `permission` gesture and the `permission` decision: `autonomy.gestures.permission` and `decide.decisions.permission` are ignored, with a warning from `config check` and `profiles check`. A permission question carries its `cause` and, when the harness can grant it, an "allow for the session" choice (`permission.resolve` takes `scope`), offered on the waiting item in the GUI and at the prompt of `rucher server chat`; it lasts for the agent's run and is lost on resume. `Agent`, `Workflow`, `RemoteTrigger`, `CronCreate`, `ScheduleWakeup`, `EnterWorktree` and `ExitWorktree` are denied to the main and the agents, a write into another open agent's worktree or sandbox is refused, and agents' Bash runs in Claude Code's OS sandbox where the host supports it.
