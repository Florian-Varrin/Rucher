---
'@rucher/carnet': minor
'@rucher/cli': minor
---

A PreToolUse hook enforces what each kind may do, through checks it can make exactly: research, plan and review agents write files only in their scratchpad and sandbox, an implement agent only in its worktree and scratchpad, and no fork may `git commit`, `push` or `stash`, except commit and stash inside a sandbox. The git check reads each command of a shell line on its own, with its own directory and any git global options, one level into `sh -c`, `eval` and `xargs`, and ignores the same words in quotes, heredocs or file names. The scratchpad is found under `CLAUDE_CODE_TMPDIR`, `/tmp` or the system temp folder. Other shell writes are left to each kind's contract. In a Rucher session the main agent can't use Claude Code's built-in Plan subagent, can't enter plan mode while a plan agent waits for its fork, and can't launch a registered agent with a subagent type that doesn't fit its kind. Each fork pairs with the Carnet agent its launch names; only forks and the plugin's own agents fall back to the latest registered one.
