# Open points

Not settled or not built yet. A resolved point is deleted; its reason moves to `decisions.md` if still useful.

- **A Rucher server and a GUI are planned**: a daemon owning the agents for several clients. No design of that daemon is fixed. The tree has a host `rucher` (`packages/carnet/src/hosts/rucher.ts`: no hooks, no command-line launch) and `@rucher/protocol` (JSON-RPC 2.0 over NDJSON, client and schemas; `packages/protocol`). Carnet and the CLI do not import that package.
- **Configurable agent kinds and workflows are planned.** Today the four kinds are hard-coded in Carnet (`packages/carnet/src/agents.ts`, `kinds.ts`, `status/model.ts`, `findings.ts`, `guard.ts`).
- **The MCP session resolver ignores `RUCHER_SESSION_ID`**: only the SessionStart hook reads it, so an MCP server started outside Claude Code's hook flow answers `NO_SESSION`.
- **The fork guard does not catch every shell write** by design (`decisions.md`); the contract covers the rest.
