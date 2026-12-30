# triage

The agent handed in findings. Each finding gets a decision, then a route: the routes are the agent's `then` steps, one finding at a time.

<!-- next:triage -->

`review_findings(name)` lists the open findings, each with its recommended route: **To decide** (no decision yet, blocking first, then those deferred in an earlier round) and **To route** (chosen for a fix, route not set). Its last line, `next: decide`, `next: route` or `next: discuss <n>`, says where to go on, so a triage cut halfway resumes where it stopped. Record each answer as it comes with `review_decide(name, [{n, decision, reason?, agent?, kind?}])`.

<!-- next:decide -->

**Pass 1, what:** one `AskUserQuestion` per finding to decide (header `R <n>/<total>`; the severity, location, text and proposed fix; `deferred earlier` when it was), so the human weighs each on its own:

- **Fix (Recommended),** its description naming the recommended route: record `fix`;
- **Ignore,** with a short reason: record `ignored`;
- **Later:** record `deferred`; it comes back next time and the review stays open.

**Discuss** (the question's "Chat about this", or free text asking to talk it over): record `discuss`, give your view in a few lines (stakes, options, recommendation), then end your turn without `AskUserQuestion` until the human settles it. Then record the outcome, call `review_findings` and go on at its `next:` line.

<!-- next:route -->

**Pass 2, how,** for the findings to route: one `AskUserQuestion` listing each with its recommended route and, for a new agent, a short name from its location, without a kind word. Options:

- **Accept all recommended (Recommended);**
- **Choose per finding:** one question each, header `R <n>/<total> how`, the recommended route first and the next ones up to four;
- free text, like `2 plan guard-git, 3 with guard-git, 4 in main, 5 ignore: <reason>`, where `with <name>` joins an agent named earlier in this pass.

The routes:

{{routes}}

Record each route: `sent`, `fixed` (in main), `promoted` (the reviewer keeps it), or `spawned` with the planned `agent` name and `kind`; or `ignored`, with its reason. A decided finding is refused (`FINDING_DECIDED`): `override: true` is only for a mistake the human points out.

`--text` shows every open finding with its route in one block, and the human answers both passes in one message, like `1 fix, 2 fix implement guard-git, 3 fix with guard-git, 4 fix plan, 5 discuss, 6 later, 7 ignore: <reason>`: `fix` alone takes the recommended route, `ok` accepts a route to set, and `discuss` is recorded with the others, then discussed as above.

<!-- next:after -->

The round ends once nothing is left to decide or route. The result lists the sent findings not delivered yet under `send to <target>:`, and says whether the review stays open on deferred findings or is closed. Then:

- **Sent findings:** `agent_step answered` on the target with `next: running`, then `SendMessage` them to its fork: it fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** once every finding is routed: `agent_start` each with a one-line `mission` and `attachments: [{type: 'findings', review: <review name>, n: [..]}]` (a worktree first when it needs one), then in a later message launch it as a fork with ``You are agent `<name>`.``, the mission, and "Your contract and brief: `agent_brief` with your name.". The brief carries the findings, so the prompt does not paste them. Choosing Fix with an agent is the human's request to launch it.

<!-- next:after_server -->

The round ends once nothing is left to decide or route. The result lists the findings sent under `sent to <target>:`, and says whether the review stays open on deferred findings or is closed. Then:

- **Sent findings:** nothing to do: the server sent them to the target, which fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** once every finding is routed: `agent_create` each with a one-line `mission` and `attachments: [{type: 'findings', review: <review name>, n: [..]}]`; the server runs it, and its brief carries the findings. Choosing Fix with an agent is the human's request to launch it.

<!-- next:promote -->

The triage kept findings for {{agent}} to fix itself: `agent_promote` {{agent}} with `kind: {{kind}}`, then see "Promoting an agent" in the rucher skill. It works in {{target}}'s worktree, and its brief lists the findings it kept.

<!-- next:promote_server -->

The triage kept findings for {{agent}} to fix itself: `agent_promote` {{agent}} with `kind: {{kind}}`: the server continues it in {{target}}'s worktree, and its brief lists the findings it kept.
