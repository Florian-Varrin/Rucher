---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

A launch can carry the steps that follow it: `then` on `agent.create`, `agent_start` and launch proposals makes an inline workflow, with chains suggested by `launch.suggest` and a selector in the GUI. Its steps are fixed at launch, and the supervisor is asked between two steps. A workflow can also loop between any two kinds, not only on a review. While a loop runs, its target is held: applying, promoting or reviewing it is refused with `TARGET_HELD`.
