---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

`chat.history` reads a conversation's whole history across compactions and pages it by entry: `before` or `after` take an entry id, `limit` is 50 by default and at most 1000, and the result gives `start` and `total` in entries and `restarted: true` when the cursor was not found. An entry may carry the model's summarized thinking (`reasoning`, `reasoningMs`, which the harness now asks for) and its tool calls (`tools`, inputs trimmed to what a client shows). The GUI chat shows a "Thought" row and one summary row for each stretch of work, opens the main in full mode, loads older history as the reader scrolls up, and shows a thinking state while the model works.
