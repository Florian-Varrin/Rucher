# Workflows

One file per built-in workflow: its steps in the frontmatter, then free notes. `pnpm run build` generates Carnet's built-in workflows (`packages/config/src/generated/workflows.ts`) from them. The format, the user and workspace layers and how a run moves are in [workflows](../workflows.md).

- [feature](feature.md): research → plan → implement → review.
- [bugfix](bugfix.md): plan → implement → review.
- [plan-implement](plan-implement.md): plan → implement.
- [spike](spike.md): research.
