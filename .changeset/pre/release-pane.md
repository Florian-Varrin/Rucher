---
'@rucher/carnet': minor
'@rucher/cli': minor
---

The status pane shows each agent's kind as a dimmed tag (`[rs]`, `[pl]`, `[im]`, `[rv]`) and its next action, and `--kind` filters `rucher status` and `rucher log`. A Main section, kept from hooks, says whether the main agent is working, waiting on you or failed; a turn you interrupt keeps showing working until the next prompt ends, as the troubleshooting page explains. "Waiting on you" lists 🧪 test first, then answer, validate, triage, apply, inject and the rest, the agent waiting longest since its last status change first; a `queue_reorder` pin shows as `1.📌` and lasts until its agent's status changes. An agent waiting on another one shows under "Waiting on agents" until that one closes. In `--watch` the legend stays at the bottom. Claude Code shows the session's line under the prompt through the plugin, and `rucher statusline` prints it for a personal status line script.
