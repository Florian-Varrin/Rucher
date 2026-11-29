---
name: triage
description: 'Shortcut of /rucher:finish for a review agent: triage.'
argument-hint: '[agent] [--text]'
disable-model-invocation: true
---

<!-- Generated from docs/kinds/review.md by pnpm run build. Do not edit. -->

# Triage a review agent

Arguments: $ARGUMENTS

Run a final action only when the human asked for it. Which agent:

- named: the agent whose name starts with it, when only one does; otherwise ask which one;
- not named, one agent waiting on a final action (`agent_list` shows `→ <action>`): that one;
- several: list them and let the human choose, with `AskUserQuestion` when possible, in no imposed order;
- none: say so in one line.

Only review agents qualify. `--text` asks for the text mode of questions or findings.

Only when the human asks: `/rucher:triage`, "triage <name>", "handle the review of <target>". `review_findings(name)` lists the pending findings, blocking first. Present them like an analyze agent's questions: one at a time by default (`AskUserQuestion`, header `R <n>/<total>`, the severity and location in the question), or in one block with `--text`. For each finding:

- **Send back to the agent** (recommended when the target is an implement agent not yet applied): the finding joins its list of fixes.
- **Fix in main** (recommended once the work is applied): the main agent makes the fix, one finding at a time.
- **Ignore,** with a short reason.

Record the decisions with `review_decide(name, [{n, decision, reason?}])` as they come (`sent`, `fixed` or `ignored`). After the last one, the review is closed and the result lists the findings to send back. When there are some, `agent_step answered` on the target with `next: running`, then `SendMessage` them to its fork: it fixes them and finishes again. A new review of the same target can follow.
