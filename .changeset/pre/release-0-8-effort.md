---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Set the effort wherever a harness and a model are set: in the config, at a launch, in a workflow step or a promotion. The model list is the account's own, with the efforts each model takes. This raises the protocol to version 6: update the CLI and the desktop app together. Before going back to 0.7, close the agents of a workflow whose steps set an effort and remove any effort from the global config, or 0.7 refuses to read them.
