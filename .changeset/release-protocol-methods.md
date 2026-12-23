---
'@rucher/protocol': minor
'@rucher/cli': minor
---

Breaking change for client authors: the protocol's methods for agents, questions, findings, launches, kinds, workflows, references and compaction are final, and Carnet's state reaches a client through `changes`, except the message queue, reply lines and plan versions, which have events of their own.
