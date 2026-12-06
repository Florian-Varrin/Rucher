---
'@rucher/carnet': minor
'@rucher/cli': minor
---

An agent's status and next actions follow what it hands in: each deliverable waits for one gesture (questions, plan, read, triage, apply), then one of its kind's `then` steps (`inject`, `resume source`, `apply`, `promote <kind>`, `spawn <kind>`, `none`), steps that no longer apply left out. An agent may recommend one with `recommended_then` at `agent_done`, shown as Recommended with its reason. Every agent also offers Modify, as the question's free text, Close and Later; a question holds four options, the recommended step, Close, Later, then **More options (e)** for the rest, which typing `e` opens too. Later also works per item: a finding deferred, or a question answered `later`, stays open. Findings deferred in a round come back once that round ends. A review's routes are its `then` steps, so a spawn `kind` must be one it spawns. Implement agents can hand in questions (schema v24), and `agent_promote` takes a `target` when the new kind needs one (`INVALID_TARGET` for the agent itself). `agent_report` adds the agent's recommended next step and gives the steps from the new `docs/actions/`.
