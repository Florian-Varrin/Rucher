---
name: next
description: 'Next action of a finished Rucher agent (first waiting when none is named): inject, validate, apply, commit or triage. Only when the human asks.'
argument-hint: '[agent] [--text]'
---

<!-- Generated from docs/kinds/*.md by pnpm run build. Do not edit. -->

# Next action of an agent

Arguments: $ARGUMENTS

Run it only when the human asked for it. `agent_report(name?)` picks the agent and shows its summary:

- named: the agent whose name starts with it, when only one does; otherwise Carnet lists the matches, so ask which one;
- not named: the first agent of "Waiting on you", the one the status line shows after `next:`;
- nothing waiting: say so in one line.

Show its text as is, then run the action of the agent's kind below, right after it. `--text` asks for the text mode of questions or findings.

## research: inject

Only when the human asks: `/rucher:next`, "<name> report", "inject <name>", "take the context of <name>", "inject and summarize <name>", "summarize <name>", "plan <name> next", "implement <name> next".

A research can end here or continue as the same agent, so after the summary ask with `AskUserQuestion`, unless the human's words already chose:

- **Inject (Recommended):** `agent_inject(name, echo: false)`: the summary already showed the "For the main" section, so it only closes the agent, removing its sandbox. "Inject all of <name>" passes `full: true` without `echo: false`. Confirm in one line: `<name> injected (<n> lines).`
- **Inject and summarize:** `agent_inject(name)` closes the agent and returns the whole "For the main", which the summary may have cut. Then write the human a summary of at most 10 lines: the answer or findings, the ranked options with their trade-offs, and the decision now theirs, with a recommendation. Read another section with `agent_inject(name, section)` only when "For the main" lacks what the summary needs; "inject all of <name> and summarize" passes `full: true`.
- **Plan next:** ask what to plan, unless the human said it. `agent_promote(name, kind: plan)`, then `SendMessage` to the agent: the plan contract from `/rucher:start:plan` and what to plan. It keeps its sandbox.
- **Implement next,** for a fork only, since a cold agent can't edit files: see "Promoting an agent" in the workflow, with `kind: implement`.
- **Later:** nothing. The agent stays waiting.

## plan: validate

Only when the human asks: `/rucher:next`, "<name> report", "validate <name>", "ask me <name>'s questions", "show <name>'s plan". Two parts: the questions when there are some, then the plan.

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

Only when the human asks: `/rucher:next`, "<name> report", "apply <name>", "commit <name>". Follow "Applying a fork" in the workflow; the summary already showed what was done, so the presentation after the checks keeps to their results and the commit message. `agent_step applying` warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.

**Tested:** when the agent is on 🧪 test, the human has tested the applied work. Ask with `AskUserQuestion`:

- **Commit (Recommended):** with the report's commit message, after checking the branch, then `agent_step committed` with the sha, `note_add` its Learnings, and remove the worktree. Free text can change the message.
- **Not yet:** nothing, it stays on test.

**Conflict** the main agent can't resolve: revert the partial apply, `agent_step answered` with `next: running` and note `conflict`, then send the fork the new base with `SendMessage`. It rebases its worktree and finishes again.

## review: triage

Only when the human asks: `/rucher:next`, "<name> report", "triage <name>", "handle the review of <target>". `review_findings(name)` lists the open findings in two groups, each finding with its recommended route: the reviewer's when it gave one (`send back` only while possible), else `send back` while the target is an implement agent not yet applied, else `in main` for a suggestion and `implement` for the rest. **To decide** holds the findings with no decision yet, blocking first, then the ones deferred in an earlier round, marked `deferred`; **To route** those chosen for a fix whose route is not set. Its last line, `next: decide` or `next: route`, names the pass to run, so a triage cut halfway resumes where it stopped. Triage runs in two passes, recording each answer at once with `review_decide(name, [{n, decision, reason?, agent?, kind?}])`. Ask the list fetched once at the start: a finding deferred in this round is not asked again before the next time the human handles the review.

**Pass 1, what:** one question per finding to decide, one at a time by default (`AskUserQuestion`, header `R <n>/<total>`, the severity, location, text and proposed fix in the question, and `deferred earlier` for a deferred one):

- **Fix (Recommended),** its description naming the recommended route: record `fix`;
- **Ignore,** with a short reason: record `ignored`;
- **Discuss:** talk the finding over with the human, then ask it again;
- **Later:** record `deferred`. The finding comes back the next time the human handles the review, which stays open; a review with only deferred findings waits last in "Waiting on you".

**Pass 2, how,** right after pass 1, for every finding to route. One `AskUserQuestion` lists them, each with its recommended route and, for a new agent, a short name from its location, never with a kind word; one agent per finding. Options:

- **Accept all recommended (Recommended);**
- **Choose per finding:** one question each, header `R <n>/<total> how`, the recommended route first;
- free text, like `2 plan guard-git, 3 with guard-git, 4 in main, 5 ignore: <reason>`, where `with <name>` joins an agent named earlier in this pass, so several findings share one agent.

The routes:

- **Send back to the agent,** only while the target is an implement agent not yet applied: the finding joins its list of fixes;
- **In main:** the main agent makes the fix;
- **Implement agent:** a new agent fixes it;
- **Plan agent:** a new agent plans the fix, when it needs choices;
- **Research agent:** a new agent confirms the cause, when it is not certain.

With send back available, a per-finding question offers send back, in main, implement and plan; research goes through free text. Record each route: `sent`, `fixed` (in main), or `spawned` with the planned `agent` name and its `kind`; a finding to route can still be `ignored`, with its reason.

A decided finding is refused (`FINDING_DECIDED`); pass `override: true` only to correct a mistake the human points out.

`--text` shows every open finding with its route in one block; the human answers both passes in one message, like `1 fix, 2 fix implement guard-git, 3 fix with guard-git, 4 fix plan, 5 discuss, 6 later, 7 ignore: <reason>`, where `fix` alone takes the recommended route and `later` records `deferred`. A finding to route takes `ok` for its recommended route, or another route.

A round ends once nothing is left to decide or route. The result then lists the sent findings not delivered yet, under `send to <target>:`. With deferred findings left, it reads `<name>: N deferred, stays open`; otherwise the review is closed and `triaged` logged. Then:

- **Sent findings:** `agent_step answered` on the target with `next: running`, then `SendMessage` them to its fork: it fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** all at once after the last finding was routed: `agent_start` each with a one-line `mission` and `attachments: [{type: 'findings', review: <review name>, n: [..]}]`, which links the findings to it (an implement agent gets its worktree first), then in a later message launch it as a fork with ``You are agent `<name>`.``, its kind's contract from its start command, the mission, and "Read your brief with `agent_brief` first.": the brief gives the review, its target and each finding with its location and proposed fix. Never paste the findings. Choosing Fix with an agent is the human's request to launch it.

A new review of the same target can follow.
