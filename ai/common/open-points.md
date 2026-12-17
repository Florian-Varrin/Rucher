# Open points

Not settled or not built yet. A resolved point is deleted; its reason moves to `decisions.md` if still useful.

- **The Rucher server runs sessions' mains only** (`packages/server`, preview): agents launched by a server main, chat targets other than `main`, autonomy, a graphical client, the cursor harness and remote clients come in later steps. `rucher fork` of a server session is not handled yet (`INTERFACE_CANNOT_LAUNCH`). The protocol only reserves the discussion-thread methods (`discussion.open|list|propose`, `discussion.changed`).
- **A token identity still accepts a session override**: the MCP resolver lets any caller name another session of the workspace, and `ensure` creates a row for an unknown full id. Harmless for main tokens today; the agent tokens of step 4 must refuse an override that differs from their identity's session (`AGENT_BOUND`).
- **A workflow loop only counts rounds of sent findings**: `loop` needs `back: resume source` on a kind that hands in findings, though the spec lets any pair of steps loop. Another deliverable has no per-item send back to count a round on.
- **Waves and structured plans are not built**: plan's `then` names `waves`, which only an interface that schedules agents runs, so it never shows in Claude Code.
- **The fork guard does not catch every shell write** by design (`decisions.md`); the contract covers the rest.
- **Later always keeps an agent in Waiting on you**, at its usual rank. A Later chosen because the agent depends on another agent's work (a CI change that needs a package another agent has not committed yet) should move it to Waiting on agents, through `blocked_on`, and bring it back by itself. Undecided:
  - Later takes an optional `blocked_on: <agent>`, offered by the main as "Later, after `<agent>`" only when the report names the dependency.
  - The release point: `blocked_on` is released when its target finishes today, while this case needs the target applied or committed, so it needs an `until` or a fixed rule for Later.
  - A plain Later, with no dependency, stays in Waiting on you but ranks last, like a review whose findings are all deferred, and its line says `later`.
- **A workflow loop blocks only the reviewer**: a triage that sends findings back sets the reviewer `blocked_on` its target (`actions/findings.ts`), but sending the target back to its reviewer for the next round sets nothing on the target, which stays on apply in Waiting on you while the review runs. Applying it then would land the next round's findings on applied code. Proposed: on the review's restart in a run, set the target `blocked_on` the reviewer, released when that round's triage ends (findings sent back, or none left); an explicit Apply stays possible behind the existing "review not triaged" warning.
