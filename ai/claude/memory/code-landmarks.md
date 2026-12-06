---
name: code-landmarks
description: Where to start reading for common changes in Carnet, the CLI and the plugin
metadata:
  type: reference
---

- Schema and migrations: `packages/carnet/src/db/schema.ts`; `schema-v<N>.test.ts` for migrations from v11 on, in `packages/carnet/tests`.
- MCP tools and their zod schemas: `packages/carnet/src/mcp/tools.ts`; server instructions: `mcp/instructions.ts`; session resolution: `mcp/session.ts`.
- Agent lifecycle and statuses: `packages/carnet/src/agents.ts`; per-kind behaviour and report summaries: `kinds.ts`; findings and triage routes: `findings.ts`; kind registry, checks and snapshots: `kind-registry.ts` (schemas in `packages/protocol/src/kinds.ts`).
- Hooks: `packages/carnet/src/hook/` (logic), `packages/cli/src/commands/hook.ts` (entry), `plugin/hooks/hooks.json` (wiring).
- Guard: `packages/carnet/src/guard.ts`, `launch.ts`, `shell.ts`; pairing: `subagents.ts`.
- Claude Code specifics: `packages/carnet/src/hosts/claude-code.ts`.
- Status pane and line: `packages/carnet/src/status/`; CLI side `packages/cli/src/commands/status.ts`, `statusline.ts`.
- Workspaces: `packages/carnet/src/workspace/`; launches: `packages/cli/src/commands/launch.ts`.
- Generated plugin files come from `docs/workflow.md` and `docs/kinds/` (`packages/cli/scripts/build-skill.ts`).

Checked against the tree on 2026-12-06.
