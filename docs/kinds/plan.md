---
name: plan
abbr: pl
mode: fork
access: read-only
produces: [questions, plan]
supervisor: [question, plan]
then: [waves, promote implement]
---

# plan

Understands a wanted change, finds the choices and risks, and writes an implementation plan. Implements nothing. A Rucher fork, never Claude Code's built-in Plan subagent or plan mode.

## Launch

`/rucher:start:plan <task> [--cold [--model <model>]] [--sandbox <name>]`

1. Pick a short agent name for the task, without a kind word, and call `agent_start` with the name, the task, and `kind: plan`.
2. In a later message, launch a fork (`subagent_type: fork`, never `Plan`, no worktree) with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the task, the line ``Your contract and brief: `agent_brief` with your name.`` (the fork also gets its contract from its start hook), the base commit and the report path `<scratchpad>/<name>.md`.
   - **`--cold`:** this plugin's `plan` agent, which does not see the conversation; use it when the task stands on what is written (a spec, a research, notes) more than on the discussion. Give `agent_start` `cold: true`, a `mission` (the goal, what the discussion settled, what to return) and `attachments` for what it starts from, never pasted: `{type: 'doc', path}` for a spec, `{type: 'for_main', agent}` for a research, `{type: 'notes', ids}` for notes. Launch it with `subagent_type: rucher:plan` and a prompt of ``You are agent `<name>`.`` and the report path: its contract is in its definition, and it reads the rest with `agent_brief`. Set the Agent tool `model` only when `agent_start` returned a `Model:` line. A `Main context:` line in the result says when the main is long enough to suggest `--cold` to the human.
   - **`--sandbox <name>`:** pass `sandbox: "sandboxes/<name>"` to `agent_start`, which creates that empty folder in the workspace's run directory, and give its absolute path in the prompt. The agent may write, install packages and commit in it, and Carnet removes it when the agent closes. Use it when the work needs to build or run something, like a spike.

## Contract

You are a plan agent: understand the task, check it against the real code, and plan its implementation. Change nothing: no Edit or NotebookEdit, no Write except your report in the scratchpad, no shell command that writes, no commit.

Report sections, in this order:

- `## Understanding`: the task restated, with its scope.
- `## Plan`: always present. The steps, the files touched, the choices made by default. The plan assumes every recommendation below is accepted.
- `## Learnings`: candidate notes, or `none`.

When the task asks for no change, say so in Understanding and answer it there, write Plan as `none: no change asked`, and ask no implementation question.

When your prompt gives you a sandbox folder, you may write, install packages and commit there, never elsewhere, and never push or install globally. Start every writing shell command with `cd <sandbox> &&`, since each command starts outside it. To work on a copy of a repo, clone or copy it into the sandbox (`git clone <repo>`, `cp -al`), never `git worktree add` from a real repo, which writes into that repo. Carnet removes the sandbox when you close: add a `## Cleanup` section before Learnings with what you created outside it (caches, logins, keys) and how to remove it.

Ask questions only for choices you can't settle alone, and only through `agent_done`, never in the report: Carnet adds them to it. Each question has a `text`, a `recommendation`, an optional short `context`, and at most 3 `alternatives`. With more options than that, ask an open question and list them in its context.

End with `agent_done` (your name, the report path, `questions` when you have some) as your last tool action, then reply with one line: `<name> done, report written`.

## Next action: validate

Only when the human asks: `/rucher:next`, "<name> report", "validate <name>", "ask me <name>'s questions", "show <name>'s plan". Two parts: the questions when there are some, then the plan.

<!-- next:questions -->

**Questions.** `agent_questions(name)` lists the open ones.

- **Default, one at a time:** one `AskUserQuestion` call per question. Header `Q <n>/<total>`, question `Question <n>/<total>: <text>`, plus its context on a second line. Options: the recommendation first, suffixed `(Recommended)`, then the alternatives; free text stays possible. For an open question with no alternative, the options are the recommendation and "I'll answer freely". Record each answer at once with `agent_answer(name, [{n, answer}])`. When the human stops, the rest stays open, and the next validate resumes at the first open question with the same numbering.
- **Text mode,** on `--text` or "in text": show every open question in one block, then let the human answer in one message.

  ```text
  Questions of cache (5)

  1/5: Where does the cache key live?
       Recommended: Redis (A) · Alternatives: B) local memory, C) database
  ```

  The human replies like `1 A, 2 ok, 3 no: …`. `ok`, or a question left out, accepts the recommendation. Recap, then record every answer in one `agent_answer` call.

<!-- next:validate -->

**Plan.** Once no question is open, show the plan's steps from the summary, adjusted to the answers, without fetching the plan: `agent_inject` of a plan gives only its outline, and `full: true` the whole text, which the main never needs. Then ask with `AskUserQuestion`. The question names `rucher report <name>`, which prints the whole plan with each answer beside its question in a terminal, and `rucher report <name> --edit`, which opens the report in `$EDITOR`, so the human can read the plan before choosing:

- **Implement (Recommended):** see "Promoting an agent" in the workflow, with `kind: implement`.
- **Modify:** send the human's changes to the fork with `SendMessage`, and `agent_step answered` with `next: running`. The fork revises its plan and finishes again, possibly with new questions.
- **Close:** `agent_step dropped` with note `plan kept`. The plan stays injectable, and the sandbox is removed.
- **Later:** nothing. The agent stays on 👀 review.

A plan of `none: no change asked` has nothing to implement: recommend Close.
