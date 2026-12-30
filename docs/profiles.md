# Autonomy profiles

A profile is a named set of [configuration](config.md) keys: which gestures the supervisor takes, what the decider decides, where applies land. You choose one at any level with `autonomy`, and every key it fixes stays overridable at that level.

In the Rucher server, `autonomy.permissions` sets the Claude Code permission mode of each runner when it starts: `default` asks as Claude Code does, `auto` lets its classifier answer and asks only when it cannot. In the claude-code interface no profile changes behaviour yet: profiles are stored, checked, resolved and shown, and wait for the Rucher server. The one exception is `deliver`: `bot`'s target `task` makes an interactive session refuse an isolated agent until `deliver` is passed at launch or set per kind. Choosing another profile at a higher level drops it, since a profile replaces the one below it whole.

## Built-in profiles

| Key                                                              | `off`   | `assist` | `auto` | `bot`          |
| ---------------------------------------------------------------- | ------- | -------- | ------ | -------------- |
| `autonomy.permissions` (the Claude Code permission mode)         | default | default  | auto   | auto           |
| `decide.decisions.{launch,routing,findings,notify}.mode`         | off     | on       | on     | on             |
| gestures `read`, `question`, `launch`, `plan`, `triage`, `apply` | human   | human    | auto   | auto           |
| gestures `commit`, `push`, `pr`                                  | human   | human    | human  | auto           |
| `deliver`                                                        | kind's  | kind's   | kind's | `pr` on `task` |
| `waves.launch`                                                   | confirm | confirm  | auto   | auto           |

`off` is the default: with no configuration, every gesture is yours.

## Your own profiles

Profiles come in layers, like agent kinds:

1. **built-in:** `off`, `assist`, `auto`, `bot`, read-only;
2. **yours:** `~/.config/rucher/profiles/*.md` (`$RUCHER_HOME/config/profiles/` with `RUCHER_HOME`);
3. **the workspace's:** `profiles/*.md` in the workspace's definition (`rucher ws path --def`).

A profile of a higher layer replaces the one of the same name below it. A workspace profile is only seen by that workspace.

A profile is a markdown file. Its frontmatter holds the keys, in YAML; its body holds usage notes, shown by `rucher profiles list` (first line) and `show`:

```markdown
---
name: bot-prudent
extends: bot
gestures: { commit: human, triage: human }
budget: { tokens: 500k, reviewRounds: 2 }
run: { review: grok-build/grok-4.7 }
---

Bot for client repos: it prepares, I keep triage and commits.
```

- **`name`:** defaults to the file name; lowercase letters, digits and dashes.
- **`extends`:** another profile of the same layer or a lower one. Only what changes needs writing. A profile may extend the one it replaces: a user `off.md` with `extends: off` starts from the built-in `off`.
- **Keys:** any [configuration](config.md) key (`run`, `decide`, `apply`, `waves`…). The autonomy keys `gestures`, `budget`, `shadow`, `supervisor` and `stopAfterEscalations` go at the top, as above, or under `autonomy`, not both.

## Checks

`rucher profiles check` loads your profiles and every workspace's (or the one given with `--ws`) and refuses:

- an unknown key or a wrong value;
- a profile that chooses another profile (`autonomy: bot` or `autonomy.profile`): use `extends`;
- an `extends` naming no profile, or a cycle of `extends`;
- `gestures.push` on `auto` while `deliver` targets `main`, on the profile resolved with its bases: nothing pushes the main branch by itself (`commit` on `auto` is accepted), and a `deliver` whose level and target don't go together;
- two files of a layer with the same `name`.

`rucher config check` runs the same checks. A configuration choosing an unknown or invalid profile is refused with `CONFIG_INVALID`.

## Commands

```sh
rucher profiles                  # list: name, layer, first line of the notes, extends
rucher profiles show bot-prudent # resolved keys, the profile that set each inherited one, the notes
rucher profiles check            # every problem, with its file
```

`--ws <name>` picks the workspace whose profiles are seen; `--json` prints `list` and `show` as JSON.
