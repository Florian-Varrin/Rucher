# triage

The agent handed in findings. Each finding gets a decision, then a route: the routes are the agent's `then` steps, one finding at a time.

<!-- next:triage -->

`review_findings(name)` lists the open findings in two groups, each finding with its recommended route: the reviewer's while it still applies, else the first route that applies. **To decide** holds the findings with no decision yet, blocking first, then the ones deferred in an earlier round, marked `deferred`; **To route** those chosen for a fix whose route is not set. Its last line, `next: decide`, `next: route` or `next: discuss <n>`, names what to run, so a triage cut halfway resumes where it stopped. Triage runs in two passes, recording each answer at once with `review_decide(name, [{n, decision, reason?, agent?, kind?}])`. A finding deferred in this round stays out of To decide until the round ends (`deferred this round` in the header), so the list can be fetched again at any time.

<!-- next:decide -->

**Pass 1, what:** one question per finding to decide, one at a time by default (`AskUserQuestion`, header `R <n>/<total>`, the severity, location, text and proposed fix in the question, and `deferred earlier` for a deferred one):

- **Fix (Recommended),** its description naming the recommended route: record `fix`;
- **Ignore,** with a short reason: record `ignored`;
- **Later:** record `deferred`. The finding comes back the next time the human handles the review, which stays open; a review with only deferred findings waits last in "Waiting on you".

**Discuss** is the question's own "Chat about this", or free text asking to talk the finding over: record `discuss` on it, give your view in a few lines (the stakes, the options, your recommendation), then **end your turn**, with no `AskUserQuestion` until the human settles it. Once settled, record the outcome, then `review_findings` and go on at its `next:` line, in the same turn.

<!-- next:route -->

**Pass 2, how,** right after pass 1, for every finding to route. One `AskUserQuestion` lists them, each with its recommended route and, for a new agent, a short name from its location, never with a kind word; one agent per finding. Options:

- **Accept all recommended (Recommended);**
- **Choose per finding:** one question each, header `R <n>/<total> how`, the recommended route first;
- free text, like `2 plan guard-git, 3 with guard-git, 4 in main, 5 ignore: <reason>`, where `with <name>` joins an agent named earlier in this pass, so several findings share one agent.

The routes:

{{routes}}

A per-finding question offers the recommended route and the next ones up to four; the others go through free text. Record each route: `sent`, `fixed` (in main), or `spawned` with the planned `agent` name and its `kind`; a finding to route can still be `ignored`, with its reason.

A decided finding is refused (`FINDING_DECIDED`); pass `override: true` only to correct a mistake the human points out.

`--text` shows every open finding with its route in one block; the human answers both passes in one message, like `1 fix, 2 fix implement guard-git, 3 fix with guard-git, 4 fix plan, 5 discuss, 6 later, 7 ignore: <reason>`, where `fix` alone takes the recommended route, `later` records `deferred`, and `discuss` is recorded with the others in the same call, then discussed as above. A finding to route takes `ok` for its recommended route, or another route.

<!-- next:after -->

A round ends once nothing is left to decide or route. The result then lists the sent findings not delivered yet, under `send to <target>:`. With deferred findings left, it reads `<name>: N deferred, stays open`; otherwise the review is closed and `triaged` logged. Then:

- **Sent findings:** `agent_step answered` on the target with `next: running`, then `SendMessage` them to its fork: it fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** all at once after the last finding was routed: `agent_start` each with a one-line `mission` and `attachments: [{type: 'findings', review: <review name>, n: [..]}]`, which links the findings to it (an agent with worktree access gets its worktree first), then in a later message launch it as a fork with ``You are agent `<name>`.``, the mission, and "Your contract and brief: `agent_brief` with your name.": the fork's start hook also gives its contract, and the brief gives the review, its target and each finding with its location and proposed fix. Never paste the findings. Choosing Fix with an agent is the human's request to launch it.

A new review of the same target can follow.
