---
name: code-landmarks
description: Where to start reading for common changes in Carnet, the CLI and the plugin
metadata:
  type: reference
---

- Schema and migrations: `packages/carnet/src/db/schema.ts`; `schema-v<N>.test.ts` for migrations from v11 on (v19 has none), in `packages/carnet/tests`.
- MCP tools and their zod schemas: `packages/carnet/src/mcp/tools.ts`; server instructions: `mcp/instructions.ts`; session resolution: `mcp/session.ts`.
- Write actions: the `Carnet` facade (`carnet.ts`), each method under `transaction` (`db/transaction.ts`); composite ones in `actions/` (`agents.ts`, `findings.ts`, `launch.ts` for start and promote, `report.ts` for inject, `brief.ts`, `discussions.ts` for the 💬 sync, input shapes in `schemas.ts`); text renderers stay in `kinds.ts` and `steps.ts`.
- Agent lifecycle and statuses: `packages/carnet/src/agents.ts`; per-kind behaviour and report summaries: `kinds.ts`; findings and triage routes: `findings.ts`; kind registry, checks and snapshots: `kind-registry.ts` (schemas in `packages/protocol/src/kinds.ts`).
- Workflows: `workflow-registry.ts` (load, checks), `workflow-runs.ts` (the `workflow_runs` rows), `workflow-steps.ts` (an agent's place in its run, start of a run step, what a spawned step inherits); the run's effect on next steps is in `next-steps.ts` and `decideText` in `kinds.ts`.
- Hooks: `packages/carnet/src/hook/` (logic), `packages/cli/src/commands/hook.ts` (entry), `plugin/hooks/hooks.json` (wiring).
- Guard: `packages/carnet/src/guard.ts`, `launch.ts`, `shell.ts`; pairing: `subagents.ts`.
- Claude Code specifics: `packages/carnet/src/hosts/claude-code.ts`.
- Status pane and line: `packages/carnet/src/status/`; CLI side `packages/cli/src/commands/status.ts`, `statusline.ts`.
- Discuss: `discussions.ts`, `actions/discussions.ts`; changes feed: `changes.ts`, `db/changes-schema.ts`; status model: `status/view.ts`, `status/model.ts`; server launch plan and `RUCHER_AGENT_ID`: `launch-plan.ts`, `mcp/session.ts`, `mcp/server.ts` (`bindArgs`); run config: `config/resolve.ts`.
- Workspaces: `packages/carnet/src/workspace/`; launches: `packages/cli/src/commands/launch.ts`.
- Generated plugin files and prompts come from `docs/workflow.md`, `docs/kinds/`, `docs/actions/` and `docs/workflows/` (`packages/cli/scripts/build-skill.ts`).

Checked against the tree on 2026-12-06.
