# ai/common

General context of the Rucher repository, for any agent and any human. The rules for this folder are in `AGENTS.md` at the repository root.

| File                               | Holds                                                                                  |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| [overview.md](overview.md)         | what Rucher is, its parts, where each is documented                                    |
| [architecture.md](architecture.md) | the packages and their rules, Carnet, core, the harness, MCP, hooks, the guard, attach |
| [decisions.md](decisions.md)       | choices that hold today and their reasons, including what was ruled out                |
| [pitfalls.md](pitfalls.md)         | traps met in this code, SQLite, Claude Code and the release pipeline                   |
| [conventions.md](conventions.md)   | code, docs, tests, branches, commits, local data                                       |
| [open-points.md](open-points.md)   | what is not settled or not built yet                                                   |

The user documentation in `docs/` and `CONTRIBUTING.md` are the reference for behaviour, commands and the release process. These files add reasons and traps, and point to `docs/` rather than repeat it.
