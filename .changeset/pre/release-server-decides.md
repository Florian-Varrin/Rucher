---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Breaking change: the server decides and the clients only show. Each waiting item comes with its next actions, carried out by the new `agent.next`; findings come with their order, recommended route and route options; sessions with what they allow (`can`), their mode and title; agents with their step and lines; questions with their options, answered by index; tool calls and permissions with a readable line and the full input; harnesses with their capabilities; the kind and workflow editors with their defaults and resolved draft. The server also keeps the agents' log in the main's chat history and tells clients when the supervisor is needed. After a triage it launches the fix agents, or leaves a launch proposal with the reason when it cannot. These protocol fields are required, so an older client is refused.
