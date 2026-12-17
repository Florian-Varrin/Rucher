# Agent kinds

One file per built-in kind: its fields in the frontmatter, then a one-line intro and its `## Contract`, the prompt an agent of that kind follows. `pnpm run build` generates Carnet's built-in kinds (`packages/config/src/generated/kinds.ts`) and one cold agent per kind (`plugins/claude-code/agents/<kind>.md`) from them. The format and the user and workspace layers are in [agents](../agents.md).

- [research](research.md), [plan](plan.md), [implement](implement.md), [review](review.md), [free](free.md).

Every kind, custom ones included, and every [workflow](../workflows.md) starts with `/rucher:start <kind|workflow>`. The text after the marker below is that skill's body (`plugins/claude-code/skills/start/SKILL.md`): Carnet resolves the kind at `agent_start` and returns the exact launch, so the skill holds nothing per kind.

<!-- skill:start -->

1. The first argument is the kind or a workflow (`agent_start` lists the registered ones when it is neither), the rest the task. A workflow starts at its first step, or at the one `--from <kind>` names. A kind that works on a target (review) takes it first: an agent with a worktree that has finished, preferably before it is applied so its fixes stay with it; `main` for the main repo's uncommitted changes; or `main:<range>`.
2. Pick a short agent name for the task, without a kind word; on a target, `<target>-check` (`main-check` for main).
3. With `--worktree`, and when the human allows worktrees, call `agent_start` once without `worktree`: its `WORKTREE_REQUIRED` error gives the exact `git worktree add` command, a branch under the `branches.prefix` (`rucher/<session>/<name>-<suffix>`) and a folder under the run directory's `worktrees/`. Run it in the agent's repo.
4. Call `agent_start` with the name, the task, the kind or workflow, the base commit, and what applies: `from` (`--from`), `target`, `worktree`, `cold: true` (`--cold`), `fork: true` (`--fork`), `model` (`--model`), `sandbox: "sandboxes/<name>"` (`--sandbox`: a throwaway folder a read-only agent may build and run things in, removed at close).
   - A cold agent (`--cold`, or a kind cold by default like review) does not see the conversation: give it a `mission` (the goal, what the discussion settled, what to return) and `attachments` by reference, never pasted: `{type: 'doc', path}`, `{type: 'for_main', agent}`, `{type: 'deliverable', agent, section: 'plan'}`, `{type: 'notes', ids}`. Cold suits a task that stands on what is written (a spec, a validated plan, findings, a self-contained question); a fork, one that came out of the discussion.
   - `WORKTREE_REQUIRED`: the kind works in a worktree. When the human allows worktrees, run the command it gives and call again with `worktree`: its path; otherwise call again with `worktree: false`, and it works in the main repo.
5. In a later message, launch it exactly as the `Launch:` line of the result says. Its contract comes from Carnet, never from the prompt.
