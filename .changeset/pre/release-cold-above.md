---
'@rucher/cli': patch
---

`context.coldAbove` now defaults to 180k, so `agent_start` suggests a cold agent only when the main context is above 180,000 tokens instead of 80,000.
