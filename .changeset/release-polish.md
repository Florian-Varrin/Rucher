---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Review triage runs in two passes: what to do for every finding first, a fix being recorded while its route waits, then one grouped question on how to fix them, where every recommended route can be accepted at once and a fix can still be ignored. `agent_start` refuses an agent name that holds a kind word or tag, since an agent keeps its name when promoted; reviews are named `<target>-check`. The plugin-behind-CLI line clears at the next prompt after `/reload-plugins`.
