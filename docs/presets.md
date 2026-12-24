# Presets

A preset says once how to launch one agent: its kind, what it runs on, and in free text how to work from there. A preset is checked and shown from the command line; launching one is not built yet.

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
- review: Claude Code, opus, effort low, in a loop with the implement, 3 rounds at most.
```

| Key       | Value                                                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------- |
| `name`    | lowercase letters, digits and dashes, the file's name by default; `:` is refused, it marks a namespace                  |
| `extends` | the preset this one starts from                                                                                         |
| `kind`    | an [agent kind](agents.md#kind-definitions); the only key a preset must end up with                                     |
| `run`     | `harness`, `harness/model`, or `{ harness, model, effort }`; what is left out follows the [usual resolution](config.md) |
| `mode`    | `fork` or `cold`, else the kind's; `cold` needs a kind with a built-in one in its `extends` chain                       |

The body is the preset's text. Rucher does not read it.

## Layers

Presets load like kinds, each layer replacing a same name below it: the built-in ones, yours in `~/.config/rucher/presets/*.md`, then the workspace's in `presets/*.md` of its definition.

To change a preset, give the new file the same name, `extends` that name, and write only what differs. `run` is taken key by key; a `run` that changes the harness keeps neither the model nor the effort below it. A body, when given, replaces the one below.

A definition that fails its checks is ignored and reported, and its name falls back to the valid definition below it.

## Built in

[`feature`](presets/feature.md): a forked plan that does its own research, then a cold implement and a cold review in a loop. It names no model.

## Commands

- `rucher presets list`: the presets of the workspace, with their layer and kind.
- `rucher presets show <name>`: each resolved value with the definition that sets it, then the text.
- `rucher presets check`: every problem and warning, with its file and key; exits 1 on a problem.

`check` reports:

- an unknown key, or a `run`, `effort` or `mode` outside its values;
- no `kind`, or one that does not exist or does not resolve;
- `extends` of an unknown preset, or a cycle;
- the name of a command Claude Code ships and offers without a terminal: the preset does not resolve.

It only warns, and keeps the preset, when a command or skill file of `~/.claude`, the run directory or a repo (`.claude/commands`, `.claude/skills`) has the same name; a skill with `user-invocable: false` does not count. Rename one of the two.

Model names are not checked, nor whether a model takes the effort: the account's model list is only read at launch.
