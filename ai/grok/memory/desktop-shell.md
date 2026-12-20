---
name: desktop-shell
description: Landmarks for the Tauri shell, its relay, and chat history events
metadata:
  type: project
---

The desktop shell lives in `packages/gui/src-tauri`. Vue talks to it through `Platform` in `packages/gui/src/platform/tauri.ts`. Architecture: `ai/common/architecture.md` (GUI). User docs: `packages/gui/README.md`.

**Why:** the shell is easy to misread as a second GUI; it is the same Vue app plus a Unix-socket relay.

**How to apply:** change protocol or chat behaviour in the Vue/protocol packages; change connect, editor, or `RUCHER_CLI` in the Rust crate. `chat.history` is `claudeHistory` in `packages/harness-claude-code/src/sdk/harness.ts`: SDK messages plus transcript events the SDK drops (`withTranscriptEvents`). Live turns append new `kind: 'event'` lines when the turn ends (`packages/gui/src/chat/store.ts`).
