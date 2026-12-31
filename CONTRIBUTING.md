# Contributing

## Development

Requires pnpm 12 (pinned by `devEngines`; npm refuses to run inside the repo).

```bash
git clone https://github.com/Florian-Varrin/Rucher.git && cd Rucher
pnpm install
pnpm run check       # format, lint, type check
pnpm run test        # the built-binary test needs pnpm run build first
pnpm run test:linked # only the tests linked to your changes
pnpm run build       # the rucher binary in packages/cli/dist
pnpm run ready       # build, check, test
```

Inside the pnpm workspace, every `@rucher/*` package resolves to its sources through the `development` export condition, so type checks and tests need no prior build. Published packages use `dist`.

### Linked tests

`pnpm run test:linked` runs, in every package, the tests linked to the uncommitted files; with a commit (`pnpm run test:linked <commit>`), to everything changed since it. `--list` prints them without running.

The link comes from `.linked-tests.json` (git-ignored): for each test file, the named functions it ran, in its own process and in the Node processes it starts, and the repo files it read or listed. Every local `pnpm run test` refreshes it (not when `CI` is set), and does so without Vite+'s task cache, so every package really runs. Recording adds about 20 % to a run (measured on `core`); `pnpm exec vp run --filter '@rucher/*' test` runs the packages without it (not `vp run -r test`, which also runs the root script, and so records). `pnpm run test:linked --record <package…>` refreshes some packages and keeps the others. A worktree without a record reads the main checkout's, and starts its own from it. A test file that fails or skips tests adds to its entry instead of replacing it; test files with no entry are counted in the output and searched through imports. A change under `scripts/` also runs the scripts' own tests. A changed file whose functions no test ran (new, or holding only types and constants) is also searched through Vitest's import graph, as `--changed` does. When a change to a known file touches lines outside its functions, the command names the file and the lines.

It is a shortcut, not the check. Not linked:

- a test that only reads a constant or a table of a file, without running its functions (the lines are named);
- a repo file read by a process a test starts, or through a command such as `git grep`;
- code a test reaches only through anonymous functions of an otherwise linked file, in a process killed before it ends, or in built `dist` code;
- a call added since the last record.

### Packages

Each package imports only the ones listed before it; `vp check` fails any other import (`ALLOWED_IMPORTS` in `vite.config.ts`):

- `protocol`: shared types, zod schemas, `RucherError`. Published.
- `system`: paths, processes, commands, git, folders: the only access to the machine.
- `config`: definition files, kinds, presets, config resolution, generated texts.
- `carnet`: the SQLite schema and one function per read or write; data only. Published.
- `render`: text built from Carnet data.
- `core`: the `Carnet` facade and its actions, hooks, guard, launch, MCP tools, attach.
- `harness-claude-code`: what is specific to Claude Code.
- `mcp`: the MCP server.
- `cli`: the `rucher` binary. Published, with every private package bundled in.
- `gui`: the graphical client, a Vue app over the protocol. Private, not bundled. Its dev loop (`pnpm run dev:agent`, the Playwright MCP) is in [packages/gui/README.md](packages/gui/README.md).

A new MCP tool goes in `packages/core/src/mcp/tools.ts` and calls one facade action; a new hook event is parsed in `packages/harness-claude-code`, decided in `packages/core/src/hook/`, wired in `plugins/claude-code/hooks/hooks.json` and entered in `packages/cli/src/commands/hook.ts`. A new write has its SQL in Carnet and its file side in core.

The toolchain is [Vite+](https://viteplus.dev). The `vite-plus` dev dependency is the source of truth; a global `vp` is optional.

To use a local build instead of the published CLI: `ln -s "$PWD/packages/cli/dist/cli.mjs" ~/.local/bin/rucher` (after `npm uninstall -g @rucher/cli`), and it injects the working tree's plugin (`plugins/claude-code`) into the sessions it starts. Validate the plugin manifest with `claude plugin validate plugins/claude-code`. A dev build must run with a temporary `RUCHER_HOME`: it would otherwise migrate your real database ahead of the installed CLI.

### Generated files

- `plugins/claude-code/skills/rucher/SKILL.md`, the core rules and the server rules (`packages/config/src/generated/core-rules.ts`, between the `prompt:core` and `prompt:server` markers) are generated from [docs/workflow.md](docs/workflow.md); `plugins/claude-code/skills/start/SKILL.md` (from [docs/kinds/README.md](docs/kinds/README.md)), `plugins/claude-code/skills/next/SKILL.md`, the cold agents (`plugins/claude-code/agents/*`) and Carnet's built-in kinds (`packages/config/src/generated/kinds.ts`) from [docs/kinds/](docs/kinds/); Carnet's next steps (`packages/config/src/generated/next-actions.ts`) from [docs/actions/](docs/actions/), cut into parts by `<!-- next:<part> -->` markers; Carnet's built-in presets (`packages/config/src/generated/presets.ts`) from [docs/presets/](docs/presets/). Edit the docs, never the generated files: `pnpm run build` regenerates them, and the tests fail when they drift. The build then copies `plugins/claude-code` into `packages/cli/plugin` (git-ignored), the copy the CLI package ships; the cli package's own build copies it too, for the publish jobs.
- Docs describe the current state only; history lives in git and the changelogs.

## Releasing

Releases go through [Changesets](https://github.com/changesets/changesets) and GitHub Actions.

- Pull requests and pushes to `develop` run `.github/workflows/verify.yml`. Pull requests from forks run it without any secret.
- Verify and both release runs share `.github/workflows/checks.yml`: parallel jobs, each building on its own, for the guards and check, the server tests (4 shards), the core tests, and the other packages' tests.
- Only pushes that change what ships trigger the release: `packages/` (not their Markdown), `plugins/` (not their README), the root `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, or a pending changeset in `.changeset/`. Docs, `.github/` and other root files skip it.
- Such a push to `master` is a release (`.github/workflows/production.yml`): it reads the pending changesets, verifies, bumps the versions, commits `CI : version bump [skip ci]` as `github-actions[bot]`, tags each bumped component (`protocol-v<version>`, `carnet-v<version>`, `cli-v<version>`) and publishes them to npm in that order. A push without a pending changeset fails. `@rucher/gui` has its own line, not on npm: a changeset naming it bumps it, tags `gui-v<version>`, and the `build-deb` job (before the tag, so a Rust failure stops the release) builds the `.deb` that the `github-release` job attaches to the `gui-v<version>` GitHub Release (a prerelease on staging), with no extra secret.
- `pnpm changeset` adds one. A summary starting with `internal:` releases without a changelog line.
- Merging a pull request is a push to `master`: before merging one that changes code, make sure it carries a changeset (ask for one or add it to the branch).
- `@rucher/protocol`, `@rucher/carnet` and `@rucher/cli` are versioned independently; a carnet release also releases the cli. `@rucher/gui` is the one private package with its own line (`gui-v<version>`), released only when a changeset names it, and only together with the cli: the release fails on a gui changeset without a cli one, and on a cli released alone whose `PROTOCOL_VERSION` differs from the one at the named app's tag (both before anything is pushed). The cli names the app version that goes with it (`appVersion` in its `package.json`, written by the version bump from `packages/gui/package.json`, and in `rucher version --json`), so its publish job waits for the app's GitHub Release; the release fails when that `.deb` cannot be downloaded, before anything is pushed if the app is not part of it (`.github/scripts/app-guard.sh`, tested by `app-guard.test.sh`). The other private packages are bundled into the cli and never released: a change in one of them, or in the plugin, needs a changeset naming `@rucher/cli`: the release fails when files under them changed since the last cli tag and no pending changeset names the cli. The Claude Code plugin has no code of its own, ships inside the cli package and takes its version.
- pnpm is pinned by `devEngines` in `package.json`; `PNPM_VERSION` in the workflows must match (checked by CI).

Betas go through the `staging` branch (`.github/workflows/staging.yml`); every push to it runs the beta release:

- Cut a beta: merge the work into `develop`, then `develop` into `staging`, and push. Never merge `master` or a feature branch into `staging` by hand. The run enters Changesets pre mode (`.changeset/pre.json`) on its first beta, bumps to `<version>-beta.<n>`, commits `CI : beta version bump [skip ci]` to `staging` only, tags `protocol-v<version>` / `carnet-v<version>` / `cli-v<version>` like a stable release, and publishes to npm under the `beta` dist-tag; `latest` never moves. Each beta needs a new changeset, as on `master`.
- Ship a stable: cut `release/<version>` from `develop`, never from `staging`, which carries beta versions and `.changeset/pre.json`. Merge it into `master` with a merge commit (admin bypass of the pull request rule; a squash loses the merge link) and push. `develop` has no pre mode, so its pending changesets give the stable versions directly. Fixes made on the release branch are merged back into `develop` too. The run then merges `master` back into `develop` (`.github/scripts/back-merge.sh`), so the next versions start above the stable ones. If that merge conflicts, `develop` is left as it was with a notice: merge `master` by hand before its next push, as the release guard fails until then. `staging` gets the release with the next beta's merge of `develop`, which usually conflicts on the old beta's versions and pre mode files: take `develop`'s versions and changesets and delete `.changeset/pre.json` and `.changeset/pre/`.
- The release guard (`.github/scripts/release-guard.sh`, tested by `release-guard.test.sh`) fails verify, the beta run and the stable run when the branch doesn't contain the last stable release commit, when a beta would be a pre-release of a version already released, when a version isn't above the last stable, or when a pending changeset was already released by a stable.
- The pack guard (`.github/scripts/pack-guard.sh`, tested by `pack-guard.test.sh`) fails verify and the CLI publish when the packed CLI lacks its plugin or its `published.json`, or carries a plugin of another version. It reads the tarball, and the publish job sends that same file, so `prepublishOnly` does not run there.
- Once the stable CLI is published, the `beta-tag` job points its `beta` dist-tag at it, unless the tag holds a newer beta (`.github/scripts/beta-tag.sh`, tested by `beta-tag.test.sh`): `rucher update` on the beta channel reads that tag alone. If the job fails, run it again alone.
- Try a beta: `npm install -g @rucher/cli@beta`; the plugin comes with it (see [the beta channel](docs/getting-started.md#the-beta-channel)). Back to stable: `npm install -g @rucher/cli@latest`.

Repository settings the release needs:

- Secret `RELEASE_PAT`: a fine-grained token on this repository with `Contents: read and write`, used to push the bump commit, the tags and the back-merge into `develop`. Its pushes start workflows, unlike the default token's, so the back-merge runs verify.
- Secret `NPM_TOKEN`: an npm automation token allowed to publish the `@rucher` scope.
- A ruleset on `master`: restrict deletions, block force pushes, require a pull request before merging, with the repository admin (the `RELEASE_PAT` owner) in the bypass list so direct pushes and the bump commit go through.
- Pull requests: squash merging only, head branches deleted on merge; approval required before running workflows from first-time contributors' forks.
