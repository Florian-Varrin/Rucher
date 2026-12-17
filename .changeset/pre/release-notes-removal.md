---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

Breaking change. Carnet notes are removed: the `note_*` tools, `rucher notes`, their injection at session start, `dream`, the `notes` attachment and the Learnings note kinds are gone, with no alias. Schema v29 deletes every note without export: run `rucher notes --md` on 0.6.0-beta.1 or earlier before upgrading to keep them, and move what is worth keeping into instruction files. A config with `decide.decisions.dream` no longer validates. `rucher ws drop --purge` now deletes only the run directory.
