---
name: report
description: "Show a finished Rucher agent's report summary, then run its next action by kind: inject a research, validate a plan agent's questions and plan, apply an implement, triage a review's findings. Use only when the human asks for an agent's report, or to handle, inject, validate, apply or triage an agent."
argument-hint: '[agent] [--text]'
---

<!-- Generated from docs/kinds/*.md by pnpm run build. Do not edit. -->

# Report of an agent

Arguments: $ARGUMENTS

Run it only when the human asked for it. Which agent:

- named: the agent whose name starts with it, when only one does; otherwise ask which one;
- not named, one agent waiting on its next action (`agent_list` shows `→ <action>`): that one;
- several: list them and let the human choose, with `AskUserQuestion` when possible, in no imposed order;
- none: say so in one line.

Then call `agent_report(name)` and show its text as is: the report's summary. Run the action of the agent's kind below right after it. `--text` asks for the text mode of questions or findings.

## research: inject

Only when the human asks: `/rucher:report`, "<name> report", "inject <name>", "take the context of <name>", "plan <name> next", "implement <name> next".

A research can end here or continue as the same agent, so after the summary ask with `AskUserQuestion`, unless the human's words already chose:

- **Inject (Recommended):** `agent_inject(name, echo: false)`: the summary already showed the "For the main" section, so it only closes the agent, removing its sandbox. "Inject all of <name>" passes `full: true` without `echo: false`. Confirm in one line: `<name> injected (<n> lines).`
- **Plan next:** ask what to plan, unless the human said it. `agent_promote(name, kind: plan)`, then `SendMessage` to the agent: the plan contract from `/rucher:start:plan` and what to plan. It keeps its sandbox.
- **Implement next,** for a fork only, since a cold agent can't edit files: see "Promoting an agent" in the workflow, with `kind: implement`.
- **Later:** nothing. The agent stays waiting.

## plan: validate

Only when the human asks: `/rucher:report`, "<name> report", "validate <name>", "ask me <name>'s questions", "show <name>'s plan". Two parts: the questions when there are some, then the plan.

**Questions.** `agent_questions(name)` lists the open ones.

- **Default, one at a time:** one `AskUserQuestion` call per question. Header `Q <n>/<total>`, question `Question <n>/<total>: <text>`, plus its context on a second line. Options: the recommendation first, suffixed `(Recommended)`, then the alternatives; free text stays possible. For an open question with no alternative, the options are the recommendation and "I'll answer freely". Record each answer at once with `agent_answer(name, [{n, answer}])`. When the human stops, the rest stays open, and the next validate resumes at the first open question with the same numbering.
- **Text mode,** on `--text` or "in text": show every open question in one block, then let the human answer in one message.

  ```text
  Questions of cache (5)

  1/5: Where does the cache key live?
       Recommended: Redis (A) · Alternatives: B) local memory, C) database
  ```

  The human replies like `1 A, 2 ok, 3 no: …`. `ok`, or a question left out, accepts the recommendation. Recap, then record every answer in one `agent_answer` call.

**Plan.** Once no question is open, `agent_inject(name, section: "plan")` gives the plan. Show it short (steps, files), adjusted to the answers, then ask with `AskUserQuestion`. The question names `rucher report <name>`, which prints the whole plan with each answer beside its question in a terminal, and `rucher report <name> --edit`, which opens the report in `$EDITOR`, so the human can read the plan before choosing:

- **Implement (Recommended):** see "Promoting an agent" in the workflow, with `kind: implement`.
- **Modify:** send the human's changes to the fork with `SendMessage`, and `agent_step answered` with `next: running`. The fork revises its plan and finishes again, possibly with new questions.
- **Close:** `agent_step dropped` with note `plan kept`. The plan stays injectable, and the sandbox is removed.
- **Later:** nothing. The agent stays on 👀 review.

A plan of `none: no change asked` has nothing to implement: recommend Close.

## implement: apply

Only when the human asks: `/rucher:report`, "<name> report", "apply <name>". Follow "Applying a fork" in the workflow; the summary already showed what was done, so the presentation after the checks keeps to their results and the commit message. `agent_step applying` warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.

**Conflict** the main agent can't resolve: revert the partial apply, `agent_step answered` with `next: running` and note `conflict`, then send the fork the new base with `SendMessage`. It rebases its worktree and finishes again.

## review: triage

Only when the human asks: `/rucher:report`, "<name> report", "triage <name>", "handle the review of <target>". `review_findings(name)` lists the pending findings, blocking first. Present them like a plan agent's questions: one at a time by default (`AskUserQuestion`, header `R <n>/<total>`, the severity and location in the question), or in one block with `--text`. For each finding:

- **Send back to the agent** (recommended when the target is an implement agent not yet applied): the finding joins its list of fixes.
- **Fix in main** (recommended once the work is applied): the main agent makes the fix, one finding at a time.
- **Ignore,** with a short reason.

Record the decisions with `review_decide(name, [{n, decision, reason?}])` as they come (`sent`, `fixed` or `ignored`). After the last one, the review is closed and the result lists the findings to send back. When there are some, `agent_step answered` on the target with `next: running`, then `SendMessage` them to its fork: it fixes them and finishes again. A new review of the same target can follow.
