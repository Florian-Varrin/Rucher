# Memory

What a workspace has learned, shared by every session of the workspace. For the journal see [sessions.md](sessions.md); for every command see the [CLI reference](reference/cli.md).

## Why

Sessions start blind. The journal records what happened in one session; a new session of the same workspace does not know that an approach was already tried and failed, that a decision was made, or that a repo hides a trap. Memory is a small set of notes, written through tools: a few come into each session at start, the rest on demand.

Notes hold what no repo's instructions can: facts across repos, decisions still in flight, dead ends, this machine's setup. What one repo needs to know belongs in that repo's own instructions, or in the workspace's `repos/<repo>.md` when it can't be committed there ([workspaces.md](workspaces.md)).

## Three kinds of information

| Kind    | Holds                                | Lifecycle                            | Where                    |
| ------- | ------------------------------------ | ------------------------------------ | ------------------------ |
| State   | where things stand now               | overwritten                          | agents, the Main line    |
| Journal | what happened, dated                 | append-only                          | events, per session      |
| Memory  | what was learned, decided, ruled out | distilled, short, dropped when wrong | notes, per **workspace** |

A journal event is a fact at a date. A note is a living claim: it stays true until someone drops it.

## Notes

| Kind       | Meaning                             | Example                                                            |
| ---------- | ----------------------------------- | ------------------------------------------------------------------ |
| `learning` | something that works, or a trap     | `[shop-api, shop-web] the web e2e tests need the api on port 4000` |
| `dead_end` | tried and given up, with the reason | `sessions on Workers: the cold start breaks the SSR cache`         |
| `decision` | a choice made, with the why         | `auth stays in sessions: the SSO partners need cookies`            |

Rules for the text: one claim per note, under 200 characters, readable without context, with its reason. No backticks, no markdown, one line.

A note is **general** (no repo) or tied to **one or more repos** of the workspace, by their name in `workspace.json` (the directory name unless set). Two repos of a workspace cannot share a name, so `rucher ws add` refuses a second `shop-api`.

Notes are numbered per workspace: each workspace starts at `#1`, and a number always means a note of the current workspace.

Adding a note very close to an active one of the same kind (same words, mostly) still adds it, and flags the likely duplicate: in the result, and in `rucher notes` (`similar to #1`). Drop one of them, or drop the old one with `replaced_by`.

A dropped note is never deleted: `rucher notes --all` shows it with its reason. Notes and citations outlive the sessions they came from.

## Who writes

Agents never call `note_add`: their report ends with a `## Learnings` section, one candidate note per line (`dead_end [shop-api] <text>`). The main agent sorts them once per step, at its end: the `Learnings` of an agent when its work is applied, injected, closed or dropped (a dropped agent is the best source of dead ends), and what it learned itself. A learning about one repo is proposed for that repo's instructions or its `repos/<repo>.md`, and you decide; the rest becomes notes. Nobody confirms a note: you see them in `rucher status` and correct afterwards with `rucher notes drop`, or `rucher notes add` by hand. The full rules are in the [workflow](workflow.md#memory).

## Citations and weight

An agent cites a note with `note_cite` when the note changed what it did ("avoided the Workers migration thanks to #14"), never for a plain read. The weight of a note is the sum of its citations, one per session, each halved every `RUCHER_MEMORY_HALF_LIFE_DAYS` active days (default 20). An active day is a day at least one session of the workspace worked, so a workspace paused for two months keeps its memory intact.

The weight only orders notes inside a kind and feeds `rucher notes --stale`: notes older than 40 active days that were never cited, or whose weight fell close to zero, for you to review. Nothing is ever dropped automatically: to prune, pick the ids from `--stale` or `--md` and drop them in one call, ids and ranges, `--dry-run` first.

## Commands

```bash
rucher notes                          # active notes, by kind
rucher notes --all                    # with the dropped ones and their reason
rucher notes --kind dead_end --repo shop-api
rucher notes --general                # only the notes without repo
rucher notes show 14                  # the note, its repos, weight and citations
rucher notes --stale                  # to review
rucher notes --md > memory.md         # a view, never read back
rucher notes add dead_end "…" --repo shop-api --repo shop-web
rucher notes drop 14 --reason "…" [--replaced-by 31]
rucher notes drop 1-60 101 --reason "moved to the repo's instructions" [--dry-run]
```

## In `rucher status`

Nothing asks you to confirm a note: you see them go by in `rucher status`. Under "Running", a "Notes" section lists what the displayed session added, cited and dropped, most recent first:

```text
Notes
  − #7   dropped   replaced by #31
  + #31  dead_end  similar to #12 · tenant SSR cache: key too wide, leaks between tenants
  ★ #14  cited     avoided the Workers migration
```

`similar to #N` flags a possible duplicate found when the note was added: drop one, or keep both if they differ. Beyond five lines the section folds to one line (`Notes  4 added · 1 cited · 1 dropped · 1 possible duplicate`), and `--all` shows only that line for each session. The section is absent when the session touched no note.

## How notes reach a session

At start (`rucher hook session-start`):

| Source                        | Brought in                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------- |
| `startup`, `clear`, `compact` | the general notes, and the notes of the session's repo when it starts in one |
| `resume`                      | nothing more: the resumed conversation still holds them                      |

A session started in its workspace's run directory has no repo, so it gets only the general notes. Other repos' notes stay out of context: one line counts them, and `note_list` with `repo` reads them. Forks run in their parent's context, so they get nothing of their own; a cold agent's brief carries the same part, plus the notes attached to it.

```text
Rucher memory of the shop workspace (2 notes, note_list for details):

Dead ends
  #14  SSR cache per tenant: key too wide, leaks across tenants
Decisions
  #21  auth stays cookie based: partners need cookies

Repo notes on demand (note_list repo): shop-api 3, shop-web 1
```

Inside each kind, notes come by weight, newest first on a tie. The part stays under `RUCHER_MEMORY_MAX_CHARACTERS` (default 1000): learnings are cut first, then decisions, dead ends last, the lowest weight first inside a kind, and the header says how many were left out. Every message also marks the day as active (`active_days`), for the weights.

To unfold, read and drop notes from the pane, see [its keys](status-pane.md#keys-in---watch).
