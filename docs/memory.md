# Memory

Where what a workspace learns is kept. For the journal see [sessions.md](sessions.md).

## No memory of its own

Rucher keeps no notes in Carnet: what is worth keeping lives in files you can read and correct by hand, and that reach every session the way instructions do.

| What is kept                                         | Where it goes                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| durable facts across repos                           | the workspace's `AGENTS.md` ([workspaces.md](workspaces.md))                    |
| how to work with Rucher on one repo                  | the workspace's `repos/<repo>.md`                                               |
| a repo's own conventions and memory, shared or local | that repo's files, as its committed `AGENTS.md` says; Rucher knows none of them |
| decisions in flight and dead ends of a task          | the journal and the reports of the session                                      |

## Learnings

Every report ends with a `## Learnings` section: candidate learnings, one per line, with the repos they hold for when they hold for some (`[shop-api] the e2e tests need the api on port 4000`), or `none`. Agents never write them anywhere else.

The main agent sorts them once per step, at its end: the Learnings of an agent when its work is applied, injected, closed or dropped (a dropped agent is the best source of dead ends), and what it learned itself. For each one it proposes the line and the file from the table above; you decide. The rules are in the [workflow](workflow.md#memory).

Keeping these files up to date is configuration, not a mechanism: a kind of your own, a step at the end of a workflow, or a task you launch when they have drifted.

A database from before 0.6.0 loses its notes at the migration, without export: copy what you want to keep into these files first (`rucher notes --md` with the previous version).
