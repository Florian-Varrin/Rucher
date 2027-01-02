# Conventions

## Language and naming

- Everything committed is in English: code, comments, docs, commit messages, `ai/`.
- Single quotes (Oxfmt `singleQuote`, `vite.config.ts`).
- No abbreviations in names, except `io`, `env`, `id`, `db`, `ctx`.
- Examples in docs, tests and fixtures use the made-up `shop` workspace (`shop-api`, `shop-web`), never real projects or people.

## Code

- Push logic into Carnet: tools infer state and defaults, take few required parameters, and return short text (see `decisions.md`).
- Comments: as few as possible, only to explain a non-obvious why, never how; never refer to a function's call site; never refer to files outside Git.
- Code and comments describe the present; history lives in Git.
- Rucher's code, docs and prompts never assume this repo's `ai/` folder: it is this repo's own agent setup, not a Rucher feature. A repo Rucher works on may have its own committed agent instructions, or none.
- Command logic in the CLI is a plain function taking an `Io` object; citty only parses arguments.
- A new write is a facade action (`Carnet` method in core, run under `transaction`) returning a typed result; its SQL is a function in Carnet, its file side is in core through system; MCP tools, CLI commands and hooks call it, never a low-level write function or SQL. Reads never write.
- Package dependencies follow one direction: entry points (`cli`), then `mcp` and `harness-*`, then `core`, then `render`, then `carnet`, `config` and `system`, then `protocol`. The allowed imports per package are the `ALLOWED_IMPORTS` map in `vite.config.ts`; `vp check` fails on any other internal import (`import-js/no-restricted-paths`, the ESLint import plugin run by oxlint). A new package gets its entry there in the same change. The same file restricts OS modules, config writes and tool SDKs per package (`no-restricted-imports` overrides); an import that needs an exception is a design question, not a new entry.

## Protocol

- Any breaking protocol change (a removed or renamed field, a field made required, a changed shape or meaning) bumps `PROTOCOL_VERSION` (`packages/protocol/src/version.ts`). The handshake is the only guard: an unbumped change reaches clients as schema errors.
- Server-side code (protocol, server, core, carnet, render, config, mcp, harness) never names a client (no "GUI", "app", "Desk", "on screen"): a client is a client. What the main prepares for a launch is a launch proposal, never a "card" (`protocol/tests/vocabulary.test.ts` greps for both).
- `PROTOCOL_MISMATCH` carries the server's `version`, `runners` and `busy` so a client can decide on a restart without a second connection; the GUI relies on it (`docs/server/protocol.md`).

## GUI

- The client shows, the server decides: a `.vue` renders and calls one named action per human gesture; it never calls the protocol itself. The GUI's `.ts` (stores, composables) hold interface state, protocol calls and the formatting of server data, never a product decision. What is possible on a session or agent, the next action and the card it opens, launched agents and their instructions, names, defaults, validation and any text sent to an agent live in core (text in render) and reach clients as data. No harness tool format, code-domain word or constant copied from core, render or config in the GUI. Selecting is not resuming: a domain action needs a human gesture. Test: would a CLI or mobile client have to rewrite this logic to behave the same? Then it goes to the server.
- A list of choices is `ui/Select.vue`, never a native `<select>` (`architecture.test.ts`, R8).
- `packages/gui/tests/architecture.test.ts` enforces it with debt lists (a file may hold at most its listed count of matches; an entry above the real count fails). The lists only shrink: a lane that removes a violation lowers its entry, and a new violation is never added to a list.
- What a gesture shows before the server confirms it goes through `packages/gui/src/desk/early.ts`: an overlay read over the state, never written into the snapshot, kept until a read started after the answer. As nothing waits on the server then, what replaces the answered item ignores answer keys until the series' `armedAt`, and work due on confirmation is run by the confirmation, not by a watcher on the overlaid list. A confirmation waits for the state and session reads only: a view with a read of its own (a plan, a job's steps) does it inside the request it sends. A lost reply whose subject is still there says so; for a `works` effect it does not ask to answer again, since the work may be running.
- Which effect to show is the server's to say (`effect`, `freeTextEffect`); without one, wait for the reply. Nothing is sent again by itself.

- The GUI never says "main" to the human, who talks to a session: a name slot (speaker, recipient, back button, row) shows the session's name; a sentence says "the session", or nothing when the subject is obvious; a code location says what it is ("uncommitted changes", "in this session"). `main` stays in protocol and Carnet values (`{to: 'main'}`, the target `main`, the route `in main`), in texts for the model and in the terminal. `architecture.test.ts` (R7) guards the client's texts; a server text the GUI shows follows the same rules.

## Docs

- `docs/` describes the current state only; history lives in Git and the changelogs.
- `docs/workflow.md`, `docs/kinds/*.md`, `docs/actions/*.md` and `docs/presets/*.md` are sources: edit them, never the generated plugin files nor `packages/config/src/generated/` (core rules, next steps, kind contracts, built-in presets), then `pnpm run build` (`CONTRIBUTING.md`, "Generated files").
- A behaviour change updates `docs/` and `ai/common/` in the same change.

## Checks and tests

- While working, run `pnpm run test:linked [commit]` rather than the full suite (`CONTRIBUTING.md` § Linked tests). It links by what each test file ran (named functions) and read of the repo, not by imports, which reach most of the suite from any file; only a file whose functions no test ran is searched by imports, and alone, so it does not widen the others. A complete local `pnpm run test` refreshes the record; CI does not. An unsure case is named in the output, never dropped in silence. The root scripts' own tests are in `scripts/`.
- `pnpm run ready` (build, check, test), or `pnpm run build && pnpm exec vp check --fix && pnpm -r test`. Commands: `CONTRIBUTING.md`.
- Tests use a temporary database and never a real location: temporary `RUCHER_HOME` and `CLAUDE_CONFIG_DIR` (and `XDG_*`, `HOME` where a code path reads them), inherited `RUCHER_*` variables stripped. Helpers: `packages/core/tests/helpers.ts`, `packages/carnet/tests/jobs-helpers.ts`.
- A test never checks elapsed time, except to catch a hang, with a limit of at least 1 s: a slow CI machine fails it with nothing broken. Use a fake clock (`vi.useFakeTimers`), count the calls or reads, or hold each side until the other is there.
- A test waits for what happens, not for a time: `vi.waitFor` always takes a limit, `LONG` from `packages/system/tests/patience.ts`, since its default is 1 s. A shell command that must still be running is held until the test writes a file, not for a `sleep`.
- Tests clean up their temporary folders: they create them under `tmpdir()`, never at a fixed path, and the shared `globalSetup` removes them (pitfall in `pitfalls.md`, "CLI and tests"). A new package's `vite.config.ts` lists `../system/tests/temp-root.ts` in `test.globalSetup`.
- Every method and tool that writes has a scenario in a `packages/gui/tests/mirror-*.test.ts` story, its key listed in `STORY_KEYS`, or a written reason in `NO_SCENARIO` (both in `mirror-keys.ts`): a story reads the views again only on the events the app listens to and compares with a fresh read. A table no trigger sees feeds `changes` by hand (`noteWorkspaceSpecs`).

## Local data

- A development build must run with a temporary `RUCHER_HOME`. It refuses to migrate the user's real database (`CARNET_REFUSED`); only the human sets `RUCHER_MIGRATE_REAL`, never an agent.
- The user's real Carnet database, Rucher config, state and Claude Code config are shared by sessions running in parallel. Never change them without telling the human first and waiting for their go. Read-only copies (`VACUUM INTO` a temporary file) are fine.

## Scope

- Work in this repository changes this repository only. Other repos of a workspace are read-only references: never plan, propose or list changes for them.

## Branches and commits

- Work lands on `develop`. `staging` (betas) and `master` (stable) are release branches the human merges into ([Releasing](#releasing)); never commit on them.
- Check `git branch --show-current` before applying or committing, and branch worktrees from `develop`.
- Only the human commits. Agents never commit, push or stash.
- Commit messages: one subject line, a plain sentence saying what changed and why, no conventional prefix, no body.
- A change that ships (`packages/`, `plugins/`, root manifests, lockfile) needs a changeset before it reaches `staging` or `master` (`CONTRIBUTING.md`, "Releasing"). The human decides when to add one.

## Releasing

The human runs every step; CI does the bumps, tags and publishing (`CONTRIBUTING.md`).

- **Beta:** everything goes into `develop` first, then merge `develop` into `staging` and push. Never merge `master` or a feature branch into `staging` by hand. Each beta needs a new changeset.
- **Stable:** cut `release/<version>` from `develop`, never from `staging`, then merge it into `master` with a merge commit (admin bypass of the pull request rule; a squash loses the merge link) and push. `develop` holds the stable versions and no pre mode, so its pending changesets give the stable bumps directly; `staging` carries beta versions and `.changeset/pre.json`.
- **Fixes made on the release branch** are merged back into `develop` too. Otherwise the production run's back-merge of `master` into `develop` brings the bump alone.
- **After the run**, `develop` holds the release and the next beta's merge of `develop` into `staging` brings it there. That merge usually conflicts (beta versions, pre mode): take `develop`'s versions and changesets and delete `.changeset/pre.json` and `.changeset/pre/`.
- **Branches cut from `develop` for a later version** merge `develop` once the release is back-merged, to pick up the bump and keep migration numbers in order.
