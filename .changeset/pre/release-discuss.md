---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Discuss is a Carnet state: `review_decide` and `agent_answer` take `discuss` on an open finding or question, which turns the agent 💬 discussing and ends the main's turn with `next: discuss <n>`. Until a decision or an answer settles it, `review_findings` and `agent_questions` mark the item, and the prompt hook adds one line per item under discussion. `discuss` on an answered question is `QUESTION_ANSWERED`. Schema v25 adds the discussions.
