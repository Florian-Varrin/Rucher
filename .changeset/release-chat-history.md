---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

`chat.history` reads a conversation's whole history across compactions and pages it by entry: `before` or `after` take an entry id, `limit` is 50 by default and at most 1000, and the result gives `start` and `total` in entries and `restarted: true` when the cursor was not found. An entry may carry the model's summarized thinking (`reasoning`, `reasoningMs`, which the harness now asks for) and its tool calls (`tools`). In the GUI conversation each stretch of work folds to one line that says what was done, which you open by mouse or with Alt and the arrows; older history loads as you scroll up, and a thinking state shows while the model works.
