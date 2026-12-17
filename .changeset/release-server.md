---
'@rucher/protocol': minor
'@rucher/cli': minor
---

Preview of the Rucher server: `rucher server start`, `status`, `stop` and `chat`, and `rucher new --interface rucher`, run a session's main agent in a background daemon through the Claude Agent SDK, with the Carnet tools served over HTTP on a per-session token, permissions sent to every client, and the session attached to the server. Needs Claude Code 2.1.345 or later. Protocol: `server.release` and the `end` runner event are removed, `StartOpts.mcp` is `{ url, token }`, and the server methods and events are final for this step.
