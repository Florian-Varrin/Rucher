# Open points

Not settled or not built yet. A resolved point is deleted; its reason moves to `decisions.md` if still useful.

- **A Rucher server and a GUI are planned**: a daemon owning the agents for several clients. No design of that daemon is fixed. The tree has a host `rucher` (`packages/carnet/src/hosts/rucher.ts`: no hooks, no command-line launch) and `@rucher/protocol` (JSON-RPC 2.0 over NDJSON, client and schemas; `packages/protocol`). Carnet and the CLI import only its kind, workflow, gesture and run-pair schemas so far.
- **Configurable agent kinds are obeyed, workflows are planned.** What is left of the kind names in Carnet: the contract a fork receives (`brief.ts`, `forkStartContext`) still comes from the built-in of the same name, the launch commands are per built-in kind (`/rucher:start:<kind>`), and `free` has no cold agent yet.
- **The MCP session resolver ignores `RUCHER_SESSION_ID`**: only the SessionStart hook reads it, so an MCP server started outside Claude Code's hook flow answers `NO_SESSION`.
- **The fork guard does not catch every shell write** by design (`decisions.md`); the contract covers the rest.
