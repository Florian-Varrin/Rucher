---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Launches go through launch proposals: the supervisor writes an instruction (`launch.request`), the main prepares the proposal with the new `launch_prepare` tool (`launch.prepare`: kind, name, task, mission, model, attachments), and the supervisor confirms it with `agent.create` and its `proposal`, or dismisses it (`launch.dismiss`). Proposals are stored in Carnet and listed in the session view. The GUI's launch dialog opens on the instruction with an optional kind or workflow, sends it to the main or launches directly after showing the proposal, shows the proposals waiting on the Desk, and offers each kind and workflow in the palette. Chat and workflow spawns keep `agent.create` without a proposal. A kind that takes a target (`kinds.list` gives each kind's `target`) gets it on the request and the proposal, and `launch.suggest` reports a bad target as a problem. `agent.create` with a `proposal` takes `name` and `task` from it, and fields the client sends override the proposal's. The name of an open proposal counts as taken, and a launch or a proposal on an archived session is refused with `SESSION_ARCHIVED`.
