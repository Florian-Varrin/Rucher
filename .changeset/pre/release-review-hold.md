---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

An agent waiting on apply while one of its reviews is open shows under "Waiting on agents" as `-> <review>` until that review is triaged or dropped, in `rucher status`, the statusline, the digest, `agent_list` and the GUI pupitre; its report offers no Apply meanwhile. A review sent back to its target, or whose open findings are all deferred, does not hold it. The agent view carries the review as `awaiting`.
