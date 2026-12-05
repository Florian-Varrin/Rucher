# Configuration

Which backend and model each agent runs on, and the autonomy settings the Rucher server will act on. With no configuration at all, Rucher behaves as described in the rest of these docs: profile `off`, every gesture yours.

## Where it lives

- **Global:** `~/.config/rucher/config.json` (`$XDG_CONFIG_HOME/rucher/config.json`, or `$RUCHER_HOME/config/config.json`). `rucher config path` prints it. The file is optional.
- **Workspace:** the same keys in the workspace's `workspace.json`, beside `name`, `repos` and `hosts` (`rucher ws edit --json`).
- **Launch:** `--model` on `/rucher:start:research --cold` and `/rucher:start:review`.

Both files are JSON. An unknown key or a wrong value is refused with `CONFIG_INVALID`, naming the file and the key.

## The three visible settings

```json
{
  "run": { "default": "claude/opus", "review": "claude/sonnet" },
  "autonomy": "off",
  "decider": "none"
}
```

- **`run`:** backend and model, as `backend/model`, or `backend` alone for that backend's default model.
  - `run.default` applies to every kind.
  - `run.<kind>` sets one kind; it is short for `run.kinds.<kind>`.
  - The long form `{ "backend": "claude", "model": "opus" }` is accepted too.
  - Backends: `claude` and `cursor`.
- **`autonomy`:** a profile, `off` (default), `assist`, `auto` or `bot`, or the detailed object `{ "profile", "shadow", "supervisor", "gestures", "budget", "stopAfterEscalations" }`.
- **`decider`:** the model for automatic decisions, as `provider/model`, or `none` (default). It is short for `decide.model`.

## Detailed keys

| Key                                           | Values                                                                                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `autonomy.gestures.<gesture>`                 | `auto` or `human`, for `permission`, `read`, `question`, `launch`, `plan`, `triage`, `apply`, `commit`, `push`, `pr`. `permission` also takes a table by tool category. |
| `autonomy.budget`                             | `tokens` (`500k`, `2M`), `waves`, `timeout` (`30m`, `4h`, `2d`), `reviewRounds`                                                                                         |
| `decide.fallback`, `decide.decisions.<usage>` | `mode` (`off`, `shadow`, `on`), `above`, `below`, `minConfidence` (0 to 1), `fallback` (`none`, `backend-small`)                                                        |
| `context.coldAbove`                           | context size above which a cold agent is suggested (`80k` by default)                                                                                                   |
| `waves.launch`                                | `confirm` or `auto`; the profile sets it                                                                                                                                |
| `apply.target`, `apply.check`                 | `main` or `branch`; the test command run after an apply                                                                                                                 |
| `providers.<name>`                            | `token` (always `env:NAME`, never the secret itself), `url`, `account`, `local`                                                                                         |

**In the claude-code host, only `run` acts:**

- a cold research or review gets its model from it;
- a fork keeps the main's model.

Every other key is checked, resolved and shown by `rucher config show`, and waits for the Rucher server.

## Resolution

Levels stack from the most general to the most precise:

1. Rucher's defaults;
2. global: its profile, then its keys;
3. workspace: its profile, then its keys;
4. launch: `--model`.

For each key, the last value written wins:

- **A profile chosen at a level** overwrites what lower levels set, for every key the profile fixes. A workspace in `bot` doesn't keep a global `gestures.commit: human`.
- **A level's own keys** correct the profile chosen at the same level: `"autonomy": { "profile": "bot", "gestures": { "commit": "human" } }`.
- **A level that chooses no profile** keeps the one below it.

`run.default` and `run.<kind>` are separate keys. A kind runs on `run.<kind>` when any level sets it, else on `run.default`:

- a global `run.review` therefore beats a workspace `run.default` for reviews;
- a `run.<kind>` that names only a model keeps the backend below it.

Rucher's defaults give research the `claude/sonnet` pair. Other kinds get `claude` with the host's own model.

`rucher config show --sources` prints each key with the level and the source that set it: `default`, `profile <name>` or `key`. It also prints the pair each kind runs on.

**Forks and promotions:**

- a fork runs on the main's backend and model;
- a promotion keeps the agent's;
- a model given for either is refused with `RUN_FIXED`.

The claude-code host runs `claude` only. A cold agent resolved to another backend is refused with `BACKEND_UNAVAILABLE`.

## Profiles

| Key                                                                            | `off`   | `assist` | `auto` | `bot`  |
| ------------------------------------------------------------------------------ | ------- | -------- | ------ | ------ |
| `decide.decisions.permission.mode`                                             | off     | shadow   | on     | on     |
| `decide.decisions.{launch,routing,findings,notify}.mode`                       | off     | on       | on     | on     |
| gestures `permission`, `read`, `question`, `launch`, `plan`, `triage`, `apply` | human   | human    | auto   | auto   |
| gestures `commit`, `push`, `pr`                                                | human   | human    | human  | auto   |
| `apply.target`                                                                 | main    | main     | main   | branch |
| `waves.launch`                                                                 | confirm | confirm  | auto   | auto   |

`rucher config check` checks the global file and every workspace with the global one. It refuses:

- `gestures.commit` or `gestures.push` set to `auto` without `apply.target: branch`, since nothing commits or pushes the main branch;
- a decider whose provider is neither built in nor declared under `providers`.
