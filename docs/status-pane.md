# The status pane

`rucher status --watch` in a side pane is how you follow a session: what the main agent is doing, what waits on you, what runs. A one-line version of it also shows in Claude Code itself. For the options see the [CLI reference](reference/cli.md); for the statuses behind it see [the MCP reference](reference/mcp.md#agent-statuses).

```bash
rucher status --watch --ws shop      # the default session of the workspace, repainted on change
rucher status -w -s shop-auth        # a given session
rucher status --all                  # every session with open agents, a Main line or note activity
rucher status --kind plan         # only the agents of one kind
```

## What it shows

A session that runs in another interface than Claude Code shows it after its name, like `cache [rucher]` for a session of the [Rucher server](server.md).

```
16:41 - shop-auth · shop

Main
  ⚙️ Step 11 Preview/Run applying (main working)

Waiting on you
  1. ❓ [pl] cache       validate · 2 questions
  2. 👀 [pl] login       validate · plan
  3. 👀 [rv] webhook-check  triage · 2 findings (1 blocking) → webhook
  4. 👀 [rs] auth        inject
  5. 📥 [im] webhook     apply

Waiting on agents
  💬 [pl] theme-pass    → webhook

Running
  ⏳ [im] billing — bricks moved to sidebar
  ⏳ [im] sso      promoted from plan

Notes
  + #31  dead_end  similar to #12 · tenant SSR cache: key too wide, leaks between tenants
  ★ #14  cited     avoided the Workers migration

[im] implement · [pl] plan · [rs] research · [rv] review
⚙️ main working · ⏸ waiting on you · ⚠ turn failed · 💬 discussing · ❓ answer · 👀 review · 📥 apply · 🧪 test · ⏳ running
```

- **The clock line** names the session and the workspace whose database is read (`16:41 - shop-auth · shop`), so a session recorded in the wrong workspace shows at once. With `--all`, it holds the clock and the workspace, and each session block starts with its name.
- **Main** is always there: what the main agent is doing (see below).
- **Waiting on you** is your queue: applied agents on test first, since their work sits uncommitted in the repo; then questions, then by next action (validate, triage, apply, inject, the rest), then the reviews whose open findings were all put off for later, the agent waiting longest first inside each (since its last status change). The main agent can pin an order with `queue_reorder`, shown as `1.📌`: a pin comes before everything and lasts until that agent's status changes. An agent named on the Main line is left out until the line moves on.
- **Waiting on agents** lists the agents waiting on another open agent of the session (`blocked_on`), whatever their status, with `→ <agent>`; each goes back to its own section once that agent closes.
- **Running** lists the agents at work. An agent that called `agent_done` but hasn't stopped yet shows `reporting`; one that ended its turn without `agent_done` shows `turn ended without agent_done, waiting`; one promoted from a research or a plan agent says so. Running also takes any open agent no other section shows, such as one named on the Main line, so no open agent ever drops off the pane.
- **Notes** lists the notes the session added (`+`), cited (`★`) and dropped (`−`), most recent first; it folds to one summary line beyond five lines, and is absent when the session touched no note (see [memory.md](memory.md)).
- **The legends** sit on the last lines of the terminal with `--watch`. When the content is too tall, it gives way above them: notes first, then running, then waiting, each cut to `… N more`.

Each agent line shows its kind as a tag, the `abbr` of the kind it runs (`[rs]` research, `[pl]` plan, `[im]` implement, `[rv]` review, or a user or workspace kind's own, see [agents.md](agents.md#kind-definitions)), dimmed in a terminal; the first legend lists only the kinds on screen, then, while it waits on you, its next action from Carnet: `validate` with the open questions or the plan for a plan agent (`answer` for another kind with questions), `triage` with the open findings (to decide or to route, or `N deferred` when all were put off) and the target for a review, `inject` for a research, `apply` for an implement, then `test`. See [agents.md](agents.md) for what each action does.

On a narrow terminal only the workspace is cut on the clock line, never the clock or the name; a note line keeps its `similar to #N` warning and cuts its text.

The pane, the Claude Code line below, `agent_list` and the `/rucher:next` queue all read one status view from Carnet, so they always agree on the order and the counts.

## The Main line

The Main line comes from two sources:

- **The hooks own the turn.** `⚙️` while the main agent works (from your prompt, or its first tool call, to Claude Code's `Stop`; an interrupted turn has no `Stop`, so it shows until the next prompt's turn ends, see [troubleshooting](troubleshooting.md)), `⏸` while it waits on an `AskUserQuestion` answer, `⚠` after a turn that ended on an API error until the next turn starts. Nothing is shown once a turn ends normally. No model call is involved, so the line can't be forgotten.
- **The tools give the text.** `table_set` and `agent_step` say what the main agent works on (`webhook applying`); once applied, the agent leaves the Main line and waits first under test.

Without a text, the line reads `⚙️ main working`, `⏸ waiting on you` or `⚠ turn failed`; with neither a text nor a turn, `idle`, dimmed, so the sections below never move.

## Keys in `--watch`

When the pane is a terminal, `--watch` reads a few keys for the displayed session (not with `--all`, where only `q` works):

| Key     | Does                                                                              |
| ------- | --------------------------------------------------------------------------------- |
| `n`     | unfold the Notes section (never folded while open), or fold it back               |
| `↑` `↓` | select a note in the unfolded section                                             |
| `enter` | show the note under its line: full text, repos, weight, citations; again to close |
| `esc`   | close the detail, or cancel a drop                                                |
| `d`     | drop the selected note: type the reason, `enter` to drop, `esc` to cancel         |
| `q`     | quit (`ctrl-c` too)                                                               |

`--watch` repaints when Carnet records a change in the workspace, when the minute of the clock turns, on a key and on a resize; between them it only checks the last change number. The refresh pauses while you type a reason. The drop is recorded for the displayed session. Without a terminal (a pipe, CI) `--watch` stays read-only.

## In Claude Code

The plugin pins one line under Claude Code's prompt, beside your own status line. Claude Code names the plugin before it:

```
rucher: ⚙️ working · next: ❓ [pl] cache validate · 2 questions · ❓1 👀2 · ⏳3 · ⛓1
```

It holds the Main state, the first agent waiting on you with its next action (the one `/rucher:next` takes without a name), counts by status, then the running (`⏳`) and blocked (`⛓`) agents. Carnet rewrites the line in a small file per session (`~/.local/state/rucher/status/<session id>.txt`) on every change, so showing it never opens the database.

- **The plugin's mod** (`plugins/claude-code/hooks/statusline.js`) shows it with nothing to set up: it reads the session's file every 2 seconds and at each turn.
- **In your own status line script**, add the line with `rucher statusline`, which reads Claude Code's status line JSON on stdin and prints the line for its `session_id`, prefixed with `rucher · `, or nothing:

  ```bash
  input=$(cat)
  rucher_line=$(rucher statusline <<<"$input")
  ```
