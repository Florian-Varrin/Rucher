---
'@rucher/carnet': minor
'@rucher/cli': minor
---

The `review_context` and `review_brief` tools are gone: a review's context and an agent's brief come from `agent_brief` and attachments. A plugin older than the CLI that still calls them gets `PLUGIN_OUTDATED`, telling it to update the plugin and restart the session; `MISSION_REQUIRED` carries the same hint.
