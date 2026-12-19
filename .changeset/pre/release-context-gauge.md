---
'@rucher/protocol': minor
'@rucher/cli': minor
---

Each server runner reports its context gauge (tokens, effective compaction threshold, window, auto-compaction) in a `context` event, readable mid-turn. `context.compactAt` asks the harness for a compaction threshold at each runner start (at least `100k`; the harness's own config may still override it, and the gauge shows the effective one), and `context.compactAbove` (80% by default) sets where the app suggests `/compact` between two steps. An agent's brief and its `agent_update` running calls end with a `Resources:` line: the rounds a workflow loop sent back, the time and tokens against `autonomy.budget.timeout` and `tokens`, shown as limits without enforcing them; `autonomy.budget.timeout` now acts in the claude-code interface too.
