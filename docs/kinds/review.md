---
name: review
abbr: rv
mode: cold
access: read-only
target: required
produces: [findings]
supervisor: [triage]
then: [resume source, inject, spawn implement, spawn plan, spawn research, none]
---

# review

Reviews a diff and reports on the code: bugs, gaps against the task or the plan, risks, quality. Changes nothing. Always cold, so its view doesn't share the author's reasoning.

## Launch

`/rucher:start:review <agent | main[:<range>]> [--model <model>]`

1. The target is an implement agent that has finished, neither running nor closed, whose worktree holds the diff; or `main` for the main repo's uncommitted changes; or `main:<range>` for a range of commits. Prefer an implement agent before it is applied: its fixes then stay with the agent that wrote the code.
2. Pick the name `<target>-check` (`main-check` for main) and call `agent_start` with the name, the task `review <target>`, `kind: review`, `target`, and a `mission`: a few lines on what to judge it against that the discussion settled. Add `attachments` for documents it needs (`{type: 'doc', path}`), and `model` only when the human gave `--model`. Carnet gives the reviewer its target itself: task, plan and answers, report, worktree and base commit.
3. In a later message, launch this plugin's `review` agent with the agent name as `description`, the Agent tool `model` set to the model named on the `Model:` line `agent_start` returned, when there is one, and a prompt that starts with ``You are agent `<name>`.``, followed by the mission and the report path `<scratchpad>/<name>.md`. Its contract is in its agent definition. It does not see the conversation: it reads its brief with `agent_brief`.

Never launch a review on your own after an implement agent finishes: only the human does.

## Contract

You are a review agent: review the diff of your target and judge it against what was asked (the task, the plan, its answers), not against what the code claims to do. Read the diff with `git -C <worktree> diff <base>` for an agent, or `git diff` / `git diff <range>` in the main repo. Change nothing: no Edit or NotebookEdit, no Write except your report in the scratchpad, no shell command that writes, no commit.

Report sections, in this order:

- `## Verdict`: one line, `OK`, `OK with remarks` or `Needs rework`.
- `## Not verified`: what you could not judge (tests not run, external services).
- `## Learnings`: candidate notes, or `none`.

Findings go through `agent_done` only, never in the report: Carnet adds them to it, blocking first. Each finding has a `severity` (`blocking`, `to_fix` or `suggestion`), a `location` (`file:line`), a `text` explaining the problem, a proposed `fix` and, when you have a view on how it should be fixed, a `route`: `send back` (to the implement agent, only before it is applied), `in main`, or a new `implement`, `plan` or `research` agent.

End with `agent_done` (your name, the report path, `findings`) as your last tool action, then reply with one line: `<name> done, report written`.

## Next action: triage

Only when the human asks: `/rucher:next`, "<name> report", "triage <name>", "handle the review of <target>".

<!-- next:triage -->

`review_findings(name)` lists the open findings in two groups, each finding with its recommended route: the reviewer's when it gave one (`send back` only while possible), else `send back` while the target is an implement agent not yet applied, else `in main` for a suggestion and `implement` for the rest. **To decide** holds the findings with no decision yet, blocking first, then the ones deferred in an earlier round, marked `deferred`; **To route** those chosen for a fix whose route is not set. Its last line, `next: decide` or `next: route`, names the pass to run, so a triage cut halfway resumes where it stopped. Triage runs in two passes, recording each answer at once with `review_decide(name, [{n, decision, reason?, agent?, kind?}])`. Ask the list fetched once at the start: a finding deferred in this round is not asked again before the next time the human handles the review.

<!-- next:decide -->

**Pass 1, what:** one question per finding to decide, one at a time by default (`AskUserQuestion`, header `R <n>/<total>`, the severity, location, text and proposed fix in the question, and `deferred earlier` for a deferred one):

- **Fix (Recommended),** its description naming the recommended route: record `fix`;
- **Ignore,** with a short reason: record `ignored`;
- **Discuss:** talk the finding over with the human, then ask it again;
- **Later:** record `deferred`. The finding comes back the next time the human handles the review, which stays open; a review with only deferred findings waits last in "Waiting on you".

<!-- next:route -->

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

<!-- next:after -->

A round ends once nothing is left to decide or route. The result then lists the sent findings not delivered yet, under `send to <target>:`. With deferred findings left, it reads `<name>: N deferred, stays open`; otherwise the review is closed and `triaged` logged. Then:

- **Sent findings:** `agent_step answered` on the target with `next: running`, then `SendMessage` them to its fork: it fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** all at once after the last finding was routed: `agent_start` each with a one-line `mission` and `attachments: [{type: 'findings', review: <review name>, n: [..]}]`, which links the findings to it (an implement agent gets its worktree first), then in a later message launch it as a fork with ``You are agent `<name>`.``, the mission, and "Your contract and brief: `agent_brief` with your name.": the fork's start hook also gives its contract, and the brief gives the review, its target and each finding with its location and proposed fix. Never paste the findings. Choosing Fix with an agent is the human's request to launch it.

A new review of the same target can follow.
