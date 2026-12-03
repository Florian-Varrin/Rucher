# Troubleshooting

What to do when the pane or a session doesn't behave as expected. For refused commands and their codes see [errors.md](reference/errors.md).

## The plugin is behind the CLI

**Signs:** a yellow line under the clock, or the Claude Code status line, says `rucher plugin X is behind the CLI Y: update the plugin, then restart the session`; new commands such as `/rucher:start:research` or `/rucher:next` are missing.

The CLI (`npm`) and the plugin (Claude Code's marketplace) update separately, and the marketplace only moves when you update it. Update both, then restart each session so it reloads its hooks:

```bash
claude plugin marketplace update rucher
claude plugin update rucher@rucher          # or rucher-beta@rucher on the beta
```

In a running session, `/reload-plugins` reloads the plugin without a restart; the lag line clears at the next prompt. Until a session runs hooks that can end a turn, it shows no ⚙️ at all rather than a ⚙️ that never goes.

## ⚙️ stays on after the main agent stopped

Claude Code runs no hook when you interrupt a turn (Esc): `Stop` is skipped on an interrupt, so the Main line and the status line keep `⚙️ main working`, or `⏸ waiting on you` if you dismissed a question, until your next prompt's turn ends. Nothing is wrong: send the next prompt, or ignore it.

Otherwise, the turn ends on Claude Code's `Stop` hook. A session whose hooks were loaded from an older plugin never gets one: update the plugin and restart the session (see above). A session that crashed without `Stop` or `SessionEnd` is reset at its next start; `rucher sessions clean` also sets sessions whose process is gone back to `idle`.

## An agent stays on `reporting`

The agent called `agent_done`, and Carnet waits for Claude Code's `SubagentStop` to publish its status. If it never comes (the conversation moved to another session, or the fork was killed), move the agent on by hand: ask the main agent for an `agent_update` to the status `agent_done` would have set (📥 apply for an implement agent, 👀 review for the others, ❓ answer with questions).

## A session split in two

Claude Code can carry a conversation on under a new session id (Remote Control, its background daemon); Rucher detects it and merges the old session into the new one, keeping the name, the agents, the Main line and the journal. Older versions could instead leave two sessions: your agents and journal under one id, new tool calls under another, so tools say `AGENT_NOT_FOUND` or "No open agents". Merge them back:

```bash
rucher sessions --all                  # find the two ids
rucher sessions merge <from> <into>    # agents, Main line and journal into <into>
```

Keep the id of the conversation still running as `<into>`.

## A trust prompt for every repo at each start

Claude Code shows "Adding a new directory … Your answer holds for this session" for each repo of the workspace you never trusted, at every start. Trust lasts only when given from the repo itself: start `claude` once in each such repo and accept the trust prompt there. Trust is stored per git root, so trusting a parent folder doesn't count.

## `No Rucher workspace here`

The command found no workspace: you are outside a run directory, without `--ws` or `RUCHER_WS`, and without a terminal to pick one. Pass `--ws <name>`. A Claude Code session started outside a workspace, a repo included, is not recorded at all: start it with `rucher new` or `rucher tmp`.
