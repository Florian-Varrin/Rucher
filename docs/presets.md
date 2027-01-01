# Presets

A preset says once how to launch one agent: its kind, what it runs on, and in free text how to work from there (it replaces [former workflows](agents.md#former-workflows)). A preset is checked and shown from the command line, and launched in a [server session](server.md).

## Format

A markdown file named after the preset:

```markdown
---
name: feature
extends: feature
run: { harness: claude-code, model: opus, effort: medium }
---

How to work from the plan on:

- implement: Claude Code, sonnet, effort medium;
- review: Claude Code, opus, effort low, in a loop with the implement, 3 rounds at most;
- the plan ends with a verify step, written last, whose `deps` are all the other steps.
```

| Key       | Value                                                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------- |
| `name`    | lowercase letters, digits and dashes, the file's name by default; `:` is refused, it marks a namespace                  |
| `extends` | the preset this one starts from                                                                                         |
| `kind`    | an [agent kind](agents.md#kind-definitions); the only key a preset must end up with                                     |
| `run`     | `harness`, `harness/model`, or `{ harness, model, effort }`; what is left out follows the [usual resolution](config.md) |
| `mode`    | `fork` or `cold`, else the kind's; `cold` needs a kind with a built-in one in its `extends` chain                       |
| `level`   | `1` to `4`, the [load](server/limits.md#levels) its agent puts on the machine, else the kind's                          |

The body is the preset's text. Rucher does not read it.

## Layers

Presets load like kinds, each layer replacing a same name below it: the built-in ones, yours in `~/.config/rucher/presets/*.md`, then the workspace's in `presets/*.md` of its definition.

To change a preset, give the new file the same name, `extends` that name, and write only what differs. `run` is taken key by key; a `run` that changes the harness keeps neither the model nor the effort below it. A body, when given, replaces the one below, all of it: the built-in [`feature`](presets/feature.md) asks for a final verify step, so a body of yours that replaces it has to ask for one too. A preset of yours, or of the workspace, that has the name of a built-in one and a text of its own, or none at all, is warned about (see [check](#commands)); one that only changes keys keeps the built-in text.

In a server session the same files are read and written by `presets.show`, `presets.check`, `presets.save`, `presets.customize`, `presets.rename` and `presets.delete`. The Settings Presets page uses those methods: a built-in stays read-only until Customize, and a fork whose run differs from the session is shown with the warning the server returns. A built-in is read-only. Customize writes the masking version under the same name, with `extends` that name and nothing else, so an untouched text follows later updates of the original. The editor still shows that inherited text while the file body is empty. Saving a text that still matches the original does not copy it. The first time the text is changed, Rucher keeps the original in its state folder. If that original then changes, `presets.show` sets `originalChanged` and gives the differences; `presets.original` takes `keep` (Keep mine) or `take` (Take the new one). A file that fails its checks, including a missing base or kind, is shown with its error, `raw` and `valid: false`; a form save is refused until it is fixed, and `save` with `raw` is the way to fix it. `rename` is refused while another preset still extends the old name. The Presets page can rename a personal preset; a refusal shows that reason and the preset stays selected. A raw save whose declared name differs from the name being saved is refused and points to Rename. A fork whose `run` sets a harness or a model is flagged: a fork keeps the session's harness and model. `presets.check` computes that warning from the draft. Each change answers an `undo` token, which `presets.undo` takes to put the files back as they were, the kept original included; it is refused once one of them changed, and after a server restart.

A definition that fails its checks is ignored and reported, and its name falls back to the valid definition below it.

## Built in

[`feature`](presets/feature.md): a forked plan that does its own research, then a cold implement and a cold review in a loop, and a last [verify](kinds/verify.md) step, once all the others are done, that tries the result as a whole. It names no model.

## Launching

A preset and a mission start the agent, with no turn of the main: a client calls `agent.create` with `preset` and `mission`, and the server names the agent from the mission. The main reads one line about it with its next turn. The main can also pass `preset` to `agent_create`, or propose it with `launch_propose`. Claude Code outside a server has no presets.

In the app, `/<name> <mission>` in the message field launches the preset in the session shown, and Ctrl+K lists them too, under "Presets". What you type there is kept as your words on the new job: `apply and commit at the end` lets its orchestrator do both without asking ([who decides](server/who-decides.md#who-decides)). A preset wins over a skill or harness command of the same name. Two kinds are listed with the reason why they cannot be launched: one with a problem, which leaves a harness command of its name usable, and one named like a group of actions (`gui`, `session`, `agent`, `job`, `ref`) or like a word that already runs an action (`vim`, `rename`, `compact`). Only the app knows those names: `presets check` does not report them. Changes to the files show up without a restart.

The agent's brief holds the mission as written, as its goal, then the preset's text under "Way of working". The agent keeps the preset as it was at launch: editing or removing the file, a resume or a promotion changes nothing.

Each value comes from what is said at launch, else the preset, else the [usual resolution](config.md) (for a fork, the main's run). The launch says where each one came from.

A launch is refused when:

- a definition of the preset's name is wrong, even with a valid one below: the error names the file and the key;
- it forks on a harness or model other than the main's. Launch it with `mode: cold`, or take `run` out of the preset. A model name and the id it stands for are the same model, as told by the account's model list: when it cannot be read, write the full id.

A command or skill file of the same name changes nothing here: `preset` only names a preset.

## Commands

- `rucher presets list`: the presets of the workspace, with their layer and kind.
- `rucher presets show <name>`: each resolved value with the definition that sets it, then the text.
- `rucher presets check`: every problem and warning, with its file and key; exits 1 on a problem.

`check` reports:

- an unknown key, or a `run`, `effort`, `mode` or `level` outside its values;
- no `kind`, or one that does not exist or does not resolve;
- `extends` of an unknown preset, or a cycle;
- the name of a command Claude Code ships and offers without a terminal: the preset does not resolve.

It warns, without refusing a save or a launch, when a preset with the name of a built-in one replaces its text by another one, or leaves it without any. `list`, `show`, the Settings page and the notice of a launch in the app say it too.

It only warns, and keeps the preset, when a command or skill file of `~/.claude`, the run directory or a repo (`.claude/commands`, `.claude/skills`) has the same name; a skill with `user-invocable: false` does not count. Rename one of the two.

Model names are not checked, nor whether a model takes the effort: the account's model list is only read at launch.
