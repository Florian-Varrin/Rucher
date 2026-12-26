# Rucher documentation

In reading order:

1. [Manifesto](manifesto.md): why Rucher exists, its principles and where it is going.
2. [Getting started](getting-started.md): install the CLI, first workspace and session, updates, the beta channel, shell completion.
3. [Workspaces](workspaces.md): definition and run directory, which workspace a command uses, rendering, trust.
4. [Sessions](sessions.md): start, name, watch, resume, drop, move and clean sessions.
5. [Agents and kinds](agents.md): research, plan, implement, review and verify agents, launching them, reports and next actions, the guard; [workflows](workflows.md) chain them, [presets](presets.md) save how to launch one.
6. [The status pane](status-pane.md): `rucher status --watch`, the Main line, its keys, and the status line in Claude Code.
7. [Memory](memory.md): where what a workspace learns is kept, and how agents' Learnings get there.
8. [Briefs and references](references.md): what a cold agent starts from, and the documents agents read by path.
9. [Configuration](config.md): harness and model per kind, autonomy profiles, how levels resolve.
10. [Autonomy profiles](profiles.md): the built-in profiles, writing your own, their checks.
11. [Workflow](workflow.md): the rules the main agent follows; the plugin's `rucher` skill is generated from it.
12. [The Rucher server](server.md): the preview of sessions run by Rucher itself, their main driven from any client.
13. [Troubleshooting](troubleshooting.md): ⚙️ stuck, an agent stuck on reporting, a split session, trust prompts.

Reference:

- [CLI](reference/cli.md): every command and option.
- [Spec index](specs.md): the format that lists the files and sections of a spec, the folders that hold one, what changed in them, the map agents are given, `spec_read`, and the `rucher spec` commands.
- [MCP tools](reference/mcp.md): the Carnet tools and the statuses they enforce.
- [Files and environment](reference/files-and-env.md): where data lives, environment variables.
- [Error codes](reference/errors.md): what each refusal means and what to do.
- [Agent kinds](kinds/): each kind's contract; the start skill and the cold agents are generated from them.
- [Workflows](workflows/): the built-in workflows, generated into Carnet.
- [Presets](presets/): the built-in preset, generated into Carnet.
- [Next actions](actions/): the steps `/rucher:next` follows, per gesture and per `then` step, generated into Carnet.
