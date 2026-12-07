# Open points

Not settled or not built yet. A resolved point is deleted; its reason moves to `decisions.md` if still useful.

- **A Rucher server and a GUI are planned**: a daemon owning the agents for several clients. No design of that daemon is fixed. The tree has a host `rucher` (`packages/carnet/src/hosts/rucher.ts`: no hooks, no command-line launch) and `@rucher/protocol` (JSON-RPC 2.0 over NDJSON, client and schemas; `packages/protocol`). Carnet and the CLI import only its kind, workflow, gesture and run-pair schemas so far. The protocol only reserves the discussion-thread methods (`discussion.open|list|propose`, `discussion.changed`).
- **A workflow loop only counts rounds of sent findings**: `loop` needs `back: resume source` on a kind that hands in findings, though the spec lets any pair of steps loop. Another deliverable has no per-item send back to count a round on.
- **The MCP session resolver reads `RUCHER_SESSION_ID` only beside `RUCHER_AGENT_ID`**: without a bound agent, a server started outside Claude Code's hook flow and without the host's session variable answers `NO_SESSION`.
- **Waves and structured plans are not built**: plan's `then` names `waves`, which only a host that schedules agents runs, so it never shows in Claude Code.
- **The fork guard does not catch every shell write** by design (`decisions.md`); the contract covers the rest.
- **Later always keeps an agent in Waiting on you**, at its usual rank. A Later chosen because the agent depends on another agent's work (a CI change that needs a package another agent has not committed yet) should move it to Waiting on agents, through `blocked_on`, and bring it back by itself. Undecided:
  - Later takes an optional `blocked_on: <agent>`, offered by the main as "Later, after `<agent>`" only when the report names the dependency.
  - The release point: `blocked_on` is released when its target finishes today, while this case needs the target applied or committed, so it needs an `until` or a fixed rule for Later.
  - A plain Later, with no dependency, stays in Waiting on you but ranks last, like a review whose findings are all deferred, and its line says `later`.
