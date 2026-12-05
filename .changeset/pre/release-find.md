---
'@rucher/carnet': minor
'@rucher/cli': minor
---

`rucher find "<question>"` finds the sessions that talked about a topic: it searches agents, notes, the journal, reports and the conversations themselves, ranked by source and recency, with a recap per session (`--all` for every workspace, `--reindex` to rebuild the index). The index stays current through database triggers and the Stop hook; `RUCHER_SEARCH_TRANSCRIPTS=0` keeps conversation text out of it.
