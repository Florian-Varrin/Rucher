---
name: code-landmarks
description: Where to start reading for common changes in each package, the CLI and the plugin
metadata:
  type: reference
---

- Package map and import rules: `ai/common/architecture.md` "Packages", `ALLOWED_IMPORTS` in `vite.config.ts`.
- Schema and migrations: `packages/carnet/src/db/schema.ts`; `schema-v<N>.test.ts` for migrations from v11 on (v19, v29 and v66 have none), in `packages/carnet/tests` (v22, v24 to v26 in `packages/core/tests`, since they use the facade).
- Data access (one function per read or write, all SQL): `packages/carnet/src/` (`sessions.ts`, `agents.ts`, `findings.ts`, `references.ts`, `step-runs.ts`, `permissions.ts`, `token-limits.ts`, `workspace-rows.ts`, `status/view.ts`); the file port is `DocumentFiles` in `context.ts`.
- Write actions: the `Carnet` facade `packages/core/src/carnet.ts`, each method under `transaction`; composite ones in `packages/core/src/actions/`; text of their results in `packages/render/src/agents/texts.ts`, fed by core's gathering in `packages/core/src/kinds.ts` and `steps.ts`.
- Protocol agent methods: schemas in `packages/protocol/src/agents.ts`, parity table `parity.ts`; the data they return mapped in `packages/core/src/agent-data.ts`; server read handlers in `packages/server/src/server.ts`.
- Server (`packages/server/src/`): the main's runners `runners.ts`, the agents' `agent-runners.ts`, orchestrators `leaders.ts`, plan steps `scheduler.ts`, token limits `token-limits.ts`; behaviour in `docs/server/`, one file per topic.
- What waits and who decides: `packages/core/src/pending.ts`, `gestures.ts`, `permissions.ts`, `push.ts`, answers in `actions/reply.ts`.
- Specs: core `specs.ts`, `spec-job.ts` (index agent), `spec-news.ts` (changes told), `spec-parts.ts`; data in `packages/carnet/src/specs.ts`, the panel's groups in `core/src/spec-groups.ts`.
- A job's destination branch: `core/src/code/destination.ts` and `under-way.ts`.
- The machine's room in words: `render/src/agents/room.ts`, shapes in `protocol/src/room.ts`; loads in words `protocol/src/level.ts`.
- What the GUI shows before the server confirms: `packages/gui/src/desk/early.ts`.
- The server's apply: core `apply-engine.ts`, `apply-tries.ts` (sent back by itself), `apply-choices.ts`, `applied-commit.ts`; app notices `notices.ts`.
- MCP tools and their zod schemas: `packages/core/src/mcp/tools.ts`, session resolution `mcp/session.ts`; the server `packages/mcp/src/server.ts`; instructions `packages/render/src/mcp/instructions.ts`.
- Agent lifecycle and statuses: `packages/carnet/src/agents.ts`; report summaries gathered in `packages/core/src/kinds.ts`, worded in `packages/render/src/agents/texts.ts`; kind registry: `packages/config/src/kind-registry.ts` (schemas, `kindDefOf`, `stepTransition` in `packages/protocol/src/kinds.ts`).
- Step chains: `packages/carnet/src/step-runs.ts` and `job-steps.ts`, `packages/core/src/chain-steps.ts` and `loop.ts`, `next-steps.ts` (gathers), `packages/render/src/agents/next-steps.ts` and `run-step.ts` (wording).
- Hooks: `packages/core/src/hook/` (logic), `packages/cli/src/commands/hook.ts` (entry), `plugins/claude-code/hooks/hooks.json` (wiring); launcher injection: `packages/core/src/launch-plan.ts` (`RucherInjection`), `packages/cli/src/injection.ts`.
- Guard: `packages/core/src/guard.ts`, `launch.ts`, `shell.ts`; pairing: `subagents.ts`.
- Attach: `packages/core/src/attach.ts`, `attachSession`/`detachSession` in `packages/carnet/src/sessions.ts`, `runLaunch` in `packages/cli/src/commands/launch.ts`.
- Claude Code specifics: `packages/harness-claude-code/src/`; the contract and registry: `packages/core/src/harnesses/registry.ts`; registration: `packages/cli/src/harnesses.ts`. Per-harness names (tools, temporary folders, launch words): `HarnessDialect`, registry `packages/render/src/harness-dialects.ts`; guard tests run per harness from `packages/core/tests/guard-harnesses.ts`.
- Grok Build: `packages/harness-grok-build/src/` (`grok-build.ts` the harness, `runner.ts`, `worker.ts` the SDK process, `gate.ts` and `hook.ts` the guard, `folder.ts`, `proof.ts` what a cut turn saved, `conversation.ts` history); its tests run on `tests/fake-sdk.ts`. Composed in `packages/server/src/run.ts`; design in `ai/common/architecture.md`, "Grok Build adapter".
- Status pane and line: `packages/render/src/status/` (line text in `line.ts`), the line file written by `packages/core/src/status/line.ts`; CLI side `packages/cli/src/commands/status.ts`, `statusline.ts`.
- Paths, processes, git, commands, editor and folder helpers: `packages/system/src/`; worktrees and sandboxes keep their rules in core (`sandbox.ts`, `code/git-trees.ts`), `rucher sessions clean` in `packages/cli/src/commands/sessions.ts`.
- Code domain (rule 9): `packages/core/src/code/` (`git-branches.ts`, `worktree-name.ts`, `git-clean.ts`, `git-trees.ts`, `agent-worktree.ts` with `WORKTREE_PROVIDER`, `deliver.ts`); the port `workspace-provider.ts`, composed in `domains.ts`; the lint lists `CODE_DEBT` in `vite.config.ts`.
- Workspaces: `packages/core/src/workspace/`, the `Workspace` type in `packages/carnet/src/workspace/model.ts`; launches: `packages/cli/src/commands/launch.ts`.
- Kinds, presets, profiles, config schema and resolver, layered loader and the generated texts: `packages/config/src/`.
- Generated plugin files and prompts come from `docs/workflow.md`, `docs/kinds/` and `docs/actions/` (`packages/cli/scripts/build-skill.ts`, which also copies the plugin into `packages/cli/plugin`; the cli package's `build` copies it as well, through `scripts/copy-plugin.ts`).

Checked against the tree on 2027-01-02.
