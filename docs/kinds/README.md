# Agent kinds

One file per built-in kind: its fields in the frontmatter, then a one-line intro and its `## Contract`, the prompt an agent of that kind follows. `pnpm run build` generates Carnet's built-in kinds (`packages/config/src/generated/kinds.ts`) and one cold agent per kind (`plugins/claude-code/agents/<kind>.md`) from them. The format and the user and workspace layers are in [agents](../agents.md).

- [research](research.md), [plan](plan.md), [implement](implement.md), [review](review.md), [verify](verify.md), [free](free.md), [spec-index](spec-index.md).

Every kind, custom ones included, starts with `/rucher:start <kind>`. The text after the marker below is that skill's body (`plugins/claude-code/skills/start/SKILL.md`): Carnet resolves the kind at `agent_start` and returns the exact launch, so the skill holds nothing per kind.

<!-- skill:start -->

1. The first argument is a kind, the rest the task. Given `--from` or anything but a kind (a preset, an old workflow), ask which kind before `agent_start` (`rucher kinds list`). Presets are app-only. `spec-index` also takes `spec`, the folder whose index it writes, and no mission. A kind with a target (review) takes it first: a finished agent with a worktree, before it is applied so the fixes can go back to it; `main` for the main repo's uncommitted changes; or `main:<range>`.
2. Name the agent after the task, short and without a kind word; on a target, `<target>-check`.
3. Call `agent_start` with the name, the task, the kind, the base commit, and what the flags ask: `target`, `cold: true`, `fork: true`, `model`, `effort`, `sandbox: "sandboxes/<name>"` (`--sandbox`: a throwaway folder a read-only agent may build in, removed at close), `deliver` (`--deliver`, or the human naming how far the code goes: `isolated`, `commit`, `pr own`…). When `--model` or `--harness` is given, or the human named a run, pass `person: true` with it.
   - A cold agent (`--cold`, or a kind cold by default like review) does not see the conversation: give it a `mission` (the goal), `why` and `done`, and its sources as `attachments`, by reference: `{type: 'doc', path}`, `{type: 'for_main', agent}`, `{type: 'deliverable', agent, section: 'plan'}`. Cold suits a task that stands on what is written (a spec, a validated plan, findings); a fork, one that came out of the discussion.
   - `ISOLATION_REQUIRED`: the kind works in an isolated space, a git worktree. When the human allows worktrees, run the `git worktree add` command it gives in the agent's repo and call again with `isolated`: its path; otherwise call again with `isolated: false`, and it works in the main repo.
4. In a later message, launch it exactly as the `Launch:` line says. The contract comes from Carnet, so the prompt does not repeat it.
