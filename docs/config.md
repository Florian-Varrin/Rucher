# Configuration

Which harness, model and effort each agent runs on, and the autonomy settings the Rucher server will act on. With no configuration at all, Rucher behaves as described in the rest of these docs: profile `off`, every gesture yours.

## Where it lives

- **Global:** `~/.config/rucher/config.json` (`$XDG_CONFIG_HOME/rucher/config.json`, or `$RUCHER_HOME/config/config.json`). `rucher config path` prints it. The file is optional.
- **API keys:** `keys.json` beside `config.json`, readable by you alone (mode 600). The settings screen masks a key and shows it on request. A key that comes from an environment variable shows the variable's name and is not copied. A provider token in the config stays `env:NAME`. File tools of agents and of the main session cannot read `keys.json`. A sandboxed Claude shell cannot open it either. The main session's shell and a Grok shell can still read the file. Showing a key on the settings screen uses `keys.reveal` on the server socket, with no extra guard.
- **Workspace:** the same keys in the workspace's `workspace.json`, beside `name`, `repos` and `harnesses` (`rucher ws edit --json`).
- **Launch:** `--model` on a cold `/rucher:start <kind>` (`--cold`, or a kind cold by default like review), `--effort`, or the `run` of a step [fixed at launch](agents.md#steps-fixed-at-launch).

Both files are JSON. An unknown key or a wrong value is refused with `CONFIG_INVALID`, naming the file and the key. A JSON error names the line and the kind of error, without quoting the text around the mistake. While a file is broken, Rucher keeps the last valid version in its state folder (`config/config.json` and `config/workspaces/<name>/workspace.json` under the state directory) and every reader uses that copy, including after a restart. The copy is written by Rucher and is not edited by hand. The settings screen shows the error, refuses every write, and reloads a file changed by hand without a restart. A refused write shows the reason, drops the previous save's message and Undo, and reloads so a file that broke meanwhile shows its banner. A later reload clears that reason. Once the file is valid again, it is the source. A `workspace.json` that has never loaded stays out of the workspace list. With no last valid copy, a cold launch is refused with `CONFIG_INVALID`; a fork or a promotion still starts, since whether a harness is off cannot be known. A fork keeps the session's run, a promotion that continues keeps the agent's, and a promotion that starts a new agent keeps the former agent's harness and model.

A write from the settings screen changes only its key and keeps the rest of the file. Reset removes the key. Undo puts the previous value back unless the file changed since.

## The three visible settings

```json
{
  "run": { "default": "claude-code/opus", "review": "claude-code/sonnet" },
  "autonomy": "off",
  "decider": "none"
}
```

- **`run`:** harness and model, as `harness/model`, or `harness` alone for that harness's default model, and the effort. A launch also takes `harness/model` where it asks for a model.
  - `run.default` applies to every kind.
  - `run.<kind>` sets one kind; it is short for `run.kinds.<kind>`.
  - The long form `{ "harness": "claude-code", "model": "opus", "effort": "low" }` is accepted too. Only the long form takes an effort.
  - `run.effort` sets the effort of every agent whose entry names none.
  - `run.allowed` lists the models a job owner may pick when nothing else names a run. Empty by default: the kind's default is used. The Settings page offers one chip per catalogue model, labelled `harness/model`. A harness that is off is marked `(off)` and cannot be added; an entry already in the list stays removable, including one the catalogue no longer knows.
  - Harnesses: `claude-code` and `grok-build`. A harness turned off in the global config is offered nowhere. A run row cannot be switched to a harness that is off; a row already on that harness can still change its model or effort. When `ANTHROPIC_API_KEY` is set, the Harnesses page names that variable: it replaces the Claude subscription.
- **`autonomy`:** a profile, `off` (default), `assist`, `auto` or `bot`, or the detailed object `{ "profile", "shadow", "supervisor", "permissions", "gestures", "budget", "stopAfterEscalations" }`.
- **`interface`:** where `rucher new` and `rucher tmp` start a session, `claude-code` (default) or `rucher` for the [Rucher server](server.md); their `--interface` flag wins.
- **`deliver`:** how far an isolated agent's code goes, as a level (`isolated`, `apply`, `commit`, `pr`) or `{ "level", "target" }` (`main`, `task`, `own`), with `deliver.kinds.<kind>` per kind; see [deliver](agents.md#how-far-the-code-goes-deliver). Each value is replaced whole: a level alone means target `main`.
- **`decider`:** the model for automatic decisions, as `provider/model`, or `none` (default). It is short for `decide.model`. The settings screen shows it with version 0.11. It does not act yet.

## Detailed keys

| Key                                                                      | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `autonomy.gestures.<gesture>`                                            | `auto` or `human`, for `read`, `question`, `launch`, `plan`, `triage`, `apply`, `commit`, `push`, `pr`.                                                                                                                                                                                                                                                                                                                                                                   |
| `autonomy.permissions`                                                   | `default` or `auto`: the Claude Code permission mode of a server runner, set by the profile (`off`, `assist` → `default`; `auto`, `bot` → `auto`) and read when each runner starts. `autonomy.gestures.permission` and `decide.decisions.permission` are obsolete: ignored, with a warning from `config check` and `profiles check`                                                                                                                                       |
| `autonomy.budget`                                                        | `tokens` (`500k`, `2M`), `waves`, `timeout` (`30m`, `4h`, `2d`), `reviewRounds` (3 by default: the rounds a [loop](agents.md#loops) sends back when its step sets none). An agent's Resources line shows `timeout` and `tokens` as its limits, without enforcing them                                                                                                                                                                                                     |
| `decide.fallback`, `decide.decisions.<usage>`                            | `mode` (`off`, `shadow`, `on`), `above`, `below`, `minConfidence` (0 to 1), `fallback` (`none`, `harness-small`)                                                                                                                                                                                                                                                                                                                                                          |
| `context.coldAbove`                                                      | context size over which a cold agent is suggested (`180k` by default)                                                                                                                                                                                                                                                                                                                                                                                                     |
| `context.compactAbove`                                                   | tokens over which the app suggests `/session:compact` between two steps (`200k` by default). The soft threshold is the lower of this and 80 % of the harness's limit (its compaction threshold, else its window). Above it, the server also compacts a fork at start and an agent before new work ([agents.md](agents.md)). An old value from 1 to 100 was a percent: ignored, with a warning from `config check`                                                         |
| `context.compactAt`                                                      | the compaction threshold the server asks its harness for at each runner start, at least `100k`; unset by default, the harness's own config deciding. The harness's config may still override it: the gauge shows the effective threshold after the conversation's first answer (Claude Code's first reading can be wrong)                                                                                                                                                 |
| `context.harnessMemory`                                                  | `true` lets the harness keep its own memory when Rucher launches the agent; `false` by default. Acts on Claude Code (`autoMemoryEnabled`) in a terminal launch and in the server. Grok Build has no such setting: the screen says the switch is for Claude Code                                                                                                                                                                                                           |
| `harness.<id>.enabled`                                                   | `false` turns a harness off. Global config only. Unset means on. An off harness is offered nowhere; a default, a type, a preset or a step that still names it says so and does not start. Rucher never replaces it. Running agents go on. OpenCode is shown as coming later and cannot be turned on                                                                                                                                                                       |
| `systemOne.light`                                                        | the model for small actions, `none` (default), `harness-small`, or `provider/model`. Does not act yet. The settings screen shows it with version 0.11                                                                                                                                                                                                                                                                                                                     |
| `systemOne.dictation`                                                    | the model for dictation, `none` (default), `whisper.cpp`, or `provider/model`. Does not act yet. The settings screen shows it with version 0.14                                                                                                                                                                                                                                                                                                                           |
| `tokens.nearHours`                                                       | a [token limit](server/limits.md#out-of-tokens) that ends within this many hours is said to be back soon (`5` by default)                                                                                                                                                                                                                                                                                                                                                 |
| `tokens.equivalents`                                                     | what [Substitute](server/limits.md#out-of-tokens) puts in place of an agent whose model is out of tokens, as `"harness/model": "harness/model"`, like `{"claude-code/opus": "claude-code/sonnet"}`; none by default. A key names a model or a word of its id (`opus`), or a harness alone for any of its models; a value naming a harness alone takes that harness's default model. A workspace's map replaces the global one whole                                       |
| `server.idleMinutes`                                                     | minutes the [Rucher server](server/sessions.md#start-and-stop) stays up with no client and no session open, then stops (`15` by default; `0` never stops)                                                                                                                                                                                                                                                                                                                 |
| `sessions.promptSuggestions`                                             | `true` has a server session's harness propose your [next message](server/sessions.md#next-message-suggestion); `false` by default. Read at each runner start                                                                                                                                                                                                                                                                                                              |
| `sessions.age.named.<past\|dormant\|archived>`, `sessions.age.tmp.<...>` | active days of the workspace an idle session waits before it is shown folded, hidden, then archived (named: `3`, `10`, `60`; temp: `2`, `4`, `10`); positive integers with past < dormant < archived                                                                                                                                                                                                                                                                      |
| `waves.launch`                                                           | `confirm` or `auto`; the profile sets it. Whether [steps](server/jobs.md#starting-the-steps) no approval covers wait for a yes                                                                                                                                                                                                                                                                                                                                            |
| `branches.prefix`                                                        | where agent branches go, `rucher/` by default: a ref path ending with `/`; Rucher's branches are `<prefix><session>/<agent>-<suffix>`                                                                                                                                                                                                                                                                                                                                     |
| `apply.check`                                                            | a light check set per project, for example a type check, never the full test suite. It runs after an apply, by the main in the claude-code interface and by the [server](server.md) for its own applies, which also run it [before a commit](server/applying.md#applying)                                                                                                                                                                                                 |
| `heavy`                                                                  | the [heavy commands](server/limits.md#heavy-commands) that agents and sessions may run only through `rucher run`: `[{ "command": "playwright test*", "points": 8 }]`. `command` is exact, `*` stands for anything; variables set before it, `cd … &&` and redirections do not hide it. `points`, what it reserves, is 4 by default; Settings shows it as a Load: light (1), medium (2), heavy (4) or very heavy (8), any other number being shown as set by hand and kept |
| `providers.<name>`                                                       | `token` (always `env:NAME`, never the secret itself), `url`, `account`, `local`. A secret typed on the System One page goes to `keys.json`, never here                                                                                                                                                                                                                                                                                                                    |

**Besides `interface` and `server.idleMinutes`, only `run`, `deliver`, `context.coldAbove`, `branches.prefix` and `autonomy.budget.timeout` act in the claude-code interface:**

- a cold research or review gets its model from `run`;
- an isolated agent's next steps follow its `deliver`, and target `task` is refused at launch for a job without a [destination](server/jobs.md#a-jobs-destination), `bot`'s included;
- a fork keeps the main's model;
- `agent_start` suggests `--cold` above `context.coldAbove`;
- `ISOLATION_REQUIRED` names the agent's branch under `branches.prefix`;
- an agent's Resources line shows `autonomy.budget.timeout` beside its time.

Every other key is checked, resolved and shown by `rucher config show`, and waits for the Rucher server.

## The machine

`machine` is read from the global config only, and refused in a `workspace.json` or a profile: there is one machine. It sets the room that agents and heavy commands share, and when the machine is too loaded. The Settings Machine page lists these keys, the sensors found with their current reading, and the defaults of this computer. It shows `machine.points` as **Maximum room**: **Automatic** removes the key, **Custom** is a slider from 20 to 100 % that writes a percentage such as `"70%"`, and any other value written in the file is shown as its share and kept until the slider moves. Saving a sensor writes only what was edited, under the key already in force, or under its id when its name is shared. A name stays shared once two sensors have borne it since the server started. A twin the server has not seen since then cannot be told apart: a write under the name covers it too. `heavy` is listed in General, under `apply.check`.

```json
{
  "machine": {
    "points": 8,
    "levels": { "3": "Heavy: keeps a game engine running." },
    "close": { "margin": 8, "seconds": 60, "availableMemory": 15, "cpu": 85 },
    "brake": { "margin": 4, "seconds": 20, "availableMemory": 6 },
    "ignoredSensors": [],
    "sensors": { "sensor-a": { "close": 85, "brake": 92 } }
  }
}
```

| Key                      | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine.points`         | the most points that agents and heavy commands share: a whole number, or a percentage of the computed limit, from `"1%"` to `"125%"`, rounded down to whole points and never under 2. Unset: the [computed limit](server/limits.md#the-total), the real capacity of the machine. The total goes under the limit when other programs or heat leave less, never over it. Rucher may [propose to raise it](server/limits.md#raising-the-limit), and writes it only if you accept |
| `machine.levels.<1-4>`   | what each [level](server/limits.md#levels) means, given to whoever chooses one. Leave out full test suites and large builds, which reserve their own points                                                                                                                                                                                                                                                                                                                   |
| `machine.close`          | a limit is close, no agent [starts](server/limits.md#room) and agents are [paused](server/limits.md#pause-and-emergency-brake): a sensor within `margin` °C of its own critical point (or at its own [`close`](#sensors)) for `seconds`, less than `availableMemory` percent of memory, or processors over `cpu` percent for `seconds`                                                                                                                                        |
| `machine.brake`          | the emergency, when agents are [frozen](server/limits.md#pause-and-emergency-brake) and none starts, forced or not: a sensor within `margin` °C (or at its own [`brake`](#sensors)) for `seconds`, or less than `availableMemory` percent of memory. Processor use alone never counts                                                                                                                                                                                         |
| bounds                   | `margin` 0 to 30 °C; `seconds` 0 to 300; `cpu` 10 to 100; `availableMemory` 1 to 50, or 0 for no limit. The brake's `margin` and `availableMemory` must be under the close ones, defaults included                                                                                                                                                                                                                                                                            |
| `machine.ignoredSensors` | sensors the limits leave out, by name (a driver's name such as `acpitz`, or a chip's name and label such as `coretemp Package id 0`) or id (`thermal_zone0`); ids may change at a reboot                                                                                                                                                                                                                                                                                      |
| `machine.sensors`        | limits of one sensor, by name or id: `{ "close": °C, "brake": °C }`, each from 20 to 150. See [Sensors](#sensors)                                                                                                                                                                                                                                                                                                                                                             |

### Sensors

Every temperature sensor the computer offers, thermal zone or chip, is read. By default its limits are those it declares: `close.margin` and `brake.margin` °C under its critical point. A sensor that declares no usable critical point is left out, and placeholder readings are always refused.

`machine.sensors` gives a sensor its own limits:

- `close` stops new agents and starts the pauses, `brake` is the [emergency](server/limits.md#pause-and-emergency-brake). Each is used as given, with no margin taken from it. How long a sensor must stay past them is still `machine.close.seconds` and `machine.brake.seconds`.
- One may be given alone: the other then follows the declared limit. On a sensor that declares none, only the given one applies, so give it a `brake` to have the emergency.
- An entry under the sensor's id wins over one under its name. A name shared by several sensors covers them all.
- `brake` must be above `close`, both given or one of them from the declared limit. Both given in the wrong order is a config error. When only the declared limit shows the wrong order, the error is logged and shown, and each limit is the lower of the given and the declared one.
- A name no sensor has is said once in the server's log, as for `ignoredSensors`.

A server started on a test home (`RUCHER_HOME`) by an agent takes `machine.sensors` and `machine.ignoredSensors` from the server that runs that agent ([`RUCHER_SENSOR_LIMITS`](reference/files-and-env.md#environment-variables)), each only when its own config does not give it; a config that gives `machine.sensors` takes no `ignoredSensors` either, which could cancel one of its limits. Settings shows only what the config files say.

While the global config cannot be loaded, whatever is wrong in it, the server keeps the last valid `machine` settings, including after a restart, and shows the error until it is fixed. A server that starts on a broken config with no last valid copy runs on the defaults, applies no [learned limit](server/limits.md#sensors-that-read-high) and shows the error.

## Resolution

Levels stack from the most general to the most precise:

1. Rucher's defaults;
2. global: its profile, then its keys;
3. workspace: its profile, then its keys;
4. launch: `--model`, `--effort`, `--deliver`.

For each key, the last value written wins:

- **A profile chosen at a level** overwrites what lower levels set, for every key the profile fixes, and replaces the profile chosen below it whole: a key only that lower profile set goes back to Rucher's default. A workspace in `bot` doesn't keep a global `gestures.commit: human`, and a workspace in `auto` doesn't keep a global `bot`'s `deliver`.
- **A level's own keys** correct the profile chosen at the same level: `"autonomy": { "profile": "bot", "gestures": { "commit": "human" } }`.
- **A level that chooses no profile** keeps the one below it.

`run.default` and `run.<kind>` are separate keys. A kind runs on `run.<kind>` when any level sets it, else on the `run.<kind>` of the nearest kind it extends, else on `run.default`:

- a global `run.review` therefore beats a workspace `run.default` for reviews;
- a `security-review` that extends `review` runs on `run.review` until `run.security-review` is set;
- a `run.<kind>` that names only a model keeps the harness and effort below it.

### Choosing harness, model and effort

Every way an agent is launched settles the three values the same way, each on its own. The first of these that sets one wins:

1. what you say for this launch (a flag, the GUI, a launch proposal you confirm);
2. the step (of a chain or a plan);
3. the [preset](presets.md);
4. the config, for a cold agent; for a fork the main's run, for a promotion the agent's.

When none of those name a harness or a model, and `run.allowed` is not empty, the owner of the job (the session, or its orchestrator) picks one entry of that list. A pick outside the list, or no pick, is refused. An empty list changes nothing. What you say, the step or the preset still wins, even outside the list. On `agent_start`, `agent_create`, `launch_propose` and `launch_prepare`, `person: true` marks the harness or model as what you said; without it, they are the owner's pick. A proposal whose preset or step already names a run refuses that pick unless `person` is set. A fork and a promotion keep their harness and model.

A level that names another harness keeps neither the model nor the effort written below it; `run.effort`, written for no harness, still applies. Naming the same harness keeps both.

A new server session takes the same three values from what its creation says, else from `run.default`. So `run.default` also sets the model and effort of new server sessions, Claude Code ones included; sessions that already exist keep what they run on.

Each launch says why it runs on each value, in the same words in the app, the server's replies and `rucher log`: `launch`, `step`, `preset <name> (<layer>)`, `the session's`, `the agent's`, `the session`, `the orchestrator`, or the config key with its level, such as `run.kinds.review (workspace · key)`.

### Effort

`low`, `medium`, `high`, `xhigh` or `max`. Where the config is what sets it, the first of these wins:

1. the `run` entry the kind runs on (`run.<kind>`, else `run.default`);
2. `run.effort`;
3. none: the harness's own default.

An entry replaces the ones after it whole: a `run.review` with no effort does not take `run.default`'s. An entry that names only an effort keeps the harness and model of the next one.

Each model takes its own levels, some none, as the harness it runs on lists them for your account in the Rucher server. An effort said at launch that the model does not take is refused; one that comes from the config or a step is not passed on, and the launch says so. The launch proposal and the plan check say so before the launch; a cold agent with no model named is checked against the account's default one. Where the server cannot read the list, or in the claude-code interface, nothing is checked.

Rucher's defaults give every kind `claude-code` with the harness's own model. Where nothing places a kind but that default, a cold agent of a server session stays on the session's harness, with that harness's default model for your account, not the session's model. The built-in `run.kinds.spec-index` (`sonnet`) stays on `claude-code`, whatever the session's harness.

`deliver` resolves the same way, after the kind's own `deliver`: `deliver.kinds.<kind>`, else that of the nearest kind it extends, else `deliver`, else the kind's.

`rucher config show --sources` prints each key with the level and the source that set it: `default`, `profile <name>` or `key`. It also prints the pair and effort each kind runs on.

**Forks and promotions:**

- a fork runs on the main's harness and model;
- a promotion keeps the agent's;
- a harness or model given for either, by the launch, a step or a preset, is refused with `RUN_FIXED` unless it is the one they keep;
- the effort may differ: a launch, a step or a preset sets it, else a fork takes the main's and a promotion the agent's. `run` in the config does not apply to them. In the claude-code interface, a fork always runs at the main's, and the result says the asked effort is not applied.

The claude-code interface runs the `claude-code` harness only. A cold agent resolved to another harness is refused with `HARNESS_UNAVAILABLE`.

## Profiles

`autonomy` names a profile: the built-in `off`, `assist`, `auto` and `bot`, or one of your own in `~/.config/rucher/profiles/` or the workspace's `profiles/`. See [Autonomy profiles](profiles.md) for what each one sets and how to write your own.

## Checks

`rucher config check` checks the global file and every workspace with the global one. It refuses:

- `gestures.push` set to `auto` while `deliver` targets `main`, since nothing pushes the main branch by itself (`gestures.commit` may be `auto`: a commit stays local, see [who decides](server/who-decides.md#committing-applied-work));
- a `deliver` whose level and target don't go together: `pr` on `main`, `apply` on `own`;
- `apply.target`, replaced by `deliver`;
- a decider whose provider is neither built in nor declared under `providers`;
- an unknown or invalid profile, with the [profile checks](profiles.md#checks).
- an invalid kind, with the [kind checks](agents.md#kind-definitions).
