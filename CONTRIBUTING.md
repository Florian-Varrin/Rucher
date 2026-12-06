# Contributing

## Development

Requires pnpm 12 (pinned by `devEngines`; npm refuses to run inside the repo).

```bash
git clone https://github.com/Florian-Varrin/Rucher.git && cd Rucher
pnpm install
pnpm run check       # format, lint, type check
pnpm run test        # the built-binary test needs pnpm run build first
pnpm run build       # the rucher binary in packages/cli/dist
pnpm run ready       # build, check, test
```

Inside the pnpm workspace, `@rucher/carnet` resolves to its sources through the `development` export condition, so type checks and tests need no prior build. Published packages use `dist`.

The toolchain is [Vite+](https://viteplus.dev). The `vite-plus` dev dependency is the source of truth; a global `vp` is optional.

To use a local build instead of the published CLI: `ln -s "$PWD/packages/cli/dist/cli.mjs" ~/.local/bin/rucher` (after `npm uninstall -g @rucher/cli`), and `claude --plugin-dir ./plugin` to load the plugin from the working tree. Validate the manifests with `claude plugin validate plugin` and `claude plugin validate .`. A dev build must run with a temporary `RUCHER_HOME`: it would otherwise migrate your real database ahead of the installed CLI.

### Generated files

- `plugin/skills/rucher/SKILL.md` and the core rules are generated from [docs/workflow.md](docs/workflow.md); `plugin/skills/start/SKILL.md` (from [docs/kinds/README.md](docs/kinds/README.md)), `plugin/skills/next/SKILL.md`, the cold agents (`plugin/agents/*`) and Carnet's built-in kinds (`packages/carnet/src/prompt/kinds.ts`) from [docs/kinds/](docs/kinds/); Carnet's next steps (`packages/carnet/src/prompt/next-actions.ts`) from [docs/actions/](docs/actions/), cut into parts by `<!-- next:<part> -->` markers; Carnet's built-in workflows (`packages/carnet/src/prompt/workflows.ts`) from [docs/workflows/](docs/workflows/). Edit the docs, never the generated files: `pnpm run build` regenerates them, and the tests fail when they drift.
- Docs describe the current state only; history lives in git and the changelogs.

## Releasing

Releases go through [Changesets](https://github.com/changesets/changesets) and GitHub Actions.

- Pull requests and pushes to `develop` run `.github/workflows/verify.yml`: the release guard, build, check, test. Pull requests from forks run it without any secret.
- Only pushes that change what ships trigger the release: `packages/` (not their Markdown), `plugin/` (not its README), `.claude-plugin/`, the root `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, or a pending changeset in `.changeset/`. Docs, `.github/` and other root files skip it.
- Such a push to `master` is a release (`.github/workflows/production.yml`): it reads the pending changesets, verifies, bumps the versions, commits `CI : version bump [skip ci]` as `github-actions[bot]`, tags each bumped component (`protocol-v<version>`, `carnet-v<version>`, `cli-v<version>`) and publishes them to npm in that order. A push without a pending changeset fails.
- `pnpm changeset` adds one. A summary starting with `internal:` releases without a changelog line.
- Merging a pull request is a push to `master`: before merging one that changes code, make sure it carries a changeset (ask for one or add it to the branch).
- `@rucher/protocol`, `@rucher/carnet` and `@rucher/cli` are versioned independently; a carnet release also releases the cli. The Claude Code plugin has no code of its own and takes the cli version.
- pnpm is pinned by `devEngines` in `package.json`; `PNPM_VERSION` in the workflows must match (checked by CI).

Betas go through the `staging` branch (`.github/workflows/staging.yml`); every push to it runs the beta release:

- Cut a beta: merge `develop` into `staging` and push. The run enters Changesets pre mode (`.changeset/pre.json`) on its first beta, bumps to `<version>-beta.<n>`, commits `CI : beta version bump [skip ci]` to `staging` only, tags `protocol-v<version>` / `carnet-v<version>` / `cli-v<version>` like a stable release, and publishes to npm under the `beta` dist-tag; `latest` never moves. Each beta needs a new changeset, as on `master`.
- Ship the betas: merge `staging` into `master`. The production run leaves pre mode, releases every package still on a beta version at its stable version, and removes `.changeset/pre.json`. The run then merges `master` back into `develop` and `staging` (`.github/scripts/back-merge.sh`), so the next betas start above the stable versions. The `staging` merge carries `[skip ci]`, since a beta run without a new changeset fails. A branch whose merge conflicts, usually `staging` with its beta versions and pre mode files, is left as it was with a notice giving the commands: merge it by hand before its next push, as the release guard fails until then.
- The release guard (`.github/scripts/release-guard.sh`, tested by `release-guard.test.sh`) fails verify, the beta run and the stable run when the branch doesn't contain the last stable release commit, when a beta would be a pre-release of a version already released, when a version isn't above the last stable, or when a pending changeset was already released by a stable.
- Try a beta: `npm install -g @rucher/cli@beta`, then switch the plugin to the `rucher-beta` entry of the marketplace, which follows the `staging` branch (see [the beta channel](docs/getting-started.md#the-beta-channel)). Back to stable: `npm install -g @rucher/cli@latest` and switch the plugin back.

Repository settings the release needs:

- Secret `RELEASE_PAT`: a fine-grained token on this repository with `Contents: read and write`, used to push the bump commit, the tags and the back-merges into `develop` and `staging`. Its pushes start workflows, unlike the default token's, so the `develop` back-merge runs verify.
- Secret `NPM_TOKEN`: an npm automation token allowed to publish the `@rucher` scope.
- A ruleset on `master`: restrict deletions, block force pushes, require a pull request before merging, with the repository admin (the `RELEASE_PAT` owner) in the bypass list so direct pushes and the bump commit go through.
- Pull requests: squash merging only, head branches deleted on merge; approval required before running workflows from first-time contributors' forks.
