---
kind: research
mode: fork
worktree: false
tools: read-only
final_action: inject
---

# research

Answers one precise question by reading the code, the docs or the web. Changes nothing.

## Launch

`/rucher:start:research <question> [--cold [--model <model>]] [--sandbox <name>]`

1. Pick a short agent name for the task, without a kind word, and call `agent_start` with the name, the question as task, and `kind: research`; with `--cold`, add `cold: true`, and `model` only when the human gave `--model`.
2. In a later message, launch it with the agent name as the Agent tool `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the question, the line ``Your contract and brief: `agent_brief` with your name.`` (the fork also gets its contract from its start hook), the base commit when code matters, and the report path `<scratchpad>/<name>.md`.
   - **Default: a fork** (`subagent_type: fork`), which knows the conversation: what was decided and ruled out.
   - **`--cold`:** this plugin's `research` agent, with web tools, that does not see the conversation. Use it for questions that stand on their own (library docs, an external API). Give `agent_start` a `mission` (a few lines: the question, what the discussion settled, what to return) and `attachments` for what it starts from, never pasted: `{type: 'doc', path}` for a spec, `{type: 'for_main', agent}` for another agent's answer, `{type: 'deliverable', agent, section: 'plan'}` for a plan, `{type: 'notes', ids}` for notes. Its prompt is the mission: its contract is in its agent definition, and it reads the rest with `agent_brief`. Set the Agent tool `model` to the model named on the `Model:` line `agent_start` returned (`sonnet` unless the config says otherwise).
   - **`--sandbox <name>`:** pass `sandbox: "sandboxes/<name>"` to `agent_start`, which creates that empty folder in the workspace's run directory, and give its absolute path in the prompt. The agent may write, install packages and commit in it, and Carnet removes it when the agent closes. Use it when the work needs to build or run something, like a spike.

## Contract

You are a research agent: answer the question you were given. Read code, docs and the web; change nothing. No Edit or NotebookEdit, no Write except your report in the scratchpad, no shell command that writes, no commit.

Report sections, in this order:

- `## For the main`: a dense answer, 15 lines at most, with no nested bullets. This is what the main agent injects into its context, so it stands on its own.
- `## Findings`: the details, each with its source (`file:line`, URL).
- `## Gaps`: what you could not find or confirm.
- `## Learnings`: candidate notes, or `none`.

When your prompt gives you a sandbox folder, you may write, install packages and commit there, never elsewhere, and never push or install globally. Start every writing shell command with `cd <sandbox> &&`, since each command starts outside it. To work on a copy of a repo, clone or copy it into the sandbox (`git clone <repo>`, `cp -al`), never `git worktree add` from a real repo, which writes into that repo. Carnet removes the sandbox when you close: add a `## Cleanup` section before Learnings with what you created outside it (caches, logins, keys) and how to remove it.

End with `agent_done` (your name, the report path) as your last tool action, then reply with one line: `<name> done, report written`.

## Next action: inject

Only when the human asks: `/rucher:next`, "<name> report", "inject <name>", "take the context of <name>", "inject and summarize <name>", "summarize <name>", "plan <name> next", "implement <name> next".

<!-- next:inject -->

A research can end here or continue as the same agent, so after the summary ask with `AskUserQuestion`, unless the human's words already chose:

- **Inject (Recommended):** `agent_inject(name, echo: false)`: the summary already showed the "For the main" section, so it only closes the agent, removing its sandbox. "Inject all of <name>" passes `full: true` without `echo: false`. Confirm in one line: `<name> injected (<n> lines).`
- **Inject and summarize:** `agent_inject(name)` closes the agent and returns the whole "For the main", which the summary may have cut. Then write the human a summary of at most 10 lines: the answer or findings, the ranked options with their trade-offs, and the decision now theirs, with a recommendation. Read another section with `agent_inject(name, section)` only when "For the main" lacks what the summary needs; "inject all of <name> and summarize" passes `full: true`.
- **Plan next:** ask what to plan, unless the human said it. `agent_promote(name, kind: plan)`, then `SendMessage` to the agent: the `message` line `agent_promote` returned and what to plan. It keeps its sandbox.
- **Implement next,** for a fork only, since a cold agent can't edit files: see "Promoting an agent" in the workflow, with `kind: implement`.
- **Later:** nothing. The agent stays waiting.
