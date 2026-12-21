---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Launches go through launch cards: the human writes an instruction (`launch.request`), the main prepares the card with the new `launch_prepare` tool (`launch.prepare`: kind, name, task, mission, model, attachments), and the human confirms it with `agent.create` and its `card`, or dismisses it (`launch.dismiss`). Cards are stored in Carnet and listed in the session view. The GUI's launch dialog opens on the instruction with an optional kind or workflow, sends it to the main or launches directly after showing the card, shows the cards waiting on the Desk, and offers each kind and workflow in the palette. Chat and workflow spawns keep `agent.create` without a card.
