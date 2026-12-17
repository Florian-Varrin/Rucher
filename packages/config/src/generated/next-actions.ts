// Generated from docs/actions/*.md by pnpm run build. Do not edit.
export const NEXT_ACTIONS: Record<string, Record<string, string>> = {
  apply: {
    ask: `The summary showed what was done. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
    option: `- **Apply:** the steps under "Apply" below.`,
    steps: `**Apply:**

1. \`agent_step applying\`. The Main line names the agent and leaves it out of "Waiting on you". It warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.
2. Diff the worktree (\`git add -N\` for new files), \`git apply -3\` into the main repo, uncommitted. Resolve conflicts.
3. Run typecheck and tests in the main repo. Audit the comments.
4. Present only the check results, how to test, the open questions with recommendations, and a one-line commit message: the summary already showed what was done.
5. \`agent_step applied\`: the agent moves to 🧪 test, first in "Waiting on you". \`tested\` is optional: it logs the test and keeps the agent on test until the commit.

**Conflict** the main agent can't resolve: revert the partial apply, \`agent_step answered\` with \`next: running\` and note \`conflict\`, then send the fork the new base with \`SendMessage\`. It rebases its worktree and finishes again.`,
    commit: `**Tested:** when the agent is on 🧪 test, the human has tested the applied work. Ask with \`AskUserQuestion\`:

- **Commit (Recommended):** with the report's commit message, after checking the branch, then \`agent_step committed\` with the sha (it closes the agent and clears its Main line), sort its Learnings ([Memory](../workflow.md#memory)), and remove the worktree and its branch. Free text can change the message.
- **Not yet:** nothing, it stays on test.`,
  },
  close: {
    option: `- **Close:** \`agent_step dropped\` with a short note. Its report stays readable, and its sandbox is removed.`,
  },
  discuss: {
    discuss: `**Under discussion: {{items}}.** Sum up in one line where it stood, then talk it over in plain chat, with no \`AskUserQuestion\`, over as many turns as the human needs. Once the human settles it, record the outcome (\`review_decide\` or \`agent_answer\`; \`later\` puts it off), then fetch the list again (\`review_findings\` or \`agent_questions\`) and go on at its \`next:\` line, in the same turn.`,
  },
  inject: {
    option: `- **Inject:** \`agent_inject(name, echo: false)\` when the summary already showed the whole section ("For the main", or a plan's outline), else \`agent_inject(name)\`. "Inject all of <name>" passes \`full: true\` without \`echo: false\`. Confirm in one line: \`<name> injected (<n> lines).\`
- **Inject and summarize:** \`agent_inject(name)\` returns the whole section, which the summary may have cut. Then write the human a summary of at most 10 lines: the answer or findings, the ranked options with their trade-offs, and the decision now theirs, with a recommendation. Read another section with \`agent_inject(name, section)\` only when the default one lacks what the summary needs; "inject all of <name> and summarize" passes \`full: true\`.`,
    steps: `**After an inject,** the agent stays open: ask with \`AskUserQuestion\` whether to **Close (Recommended)** it (\`agent_step dropped\` with note \`injected\`, which removes its sandbox) or keep it for **Later**.`,
    route: `- **In main:** the main agent makes the fix;`,
  },
  later: {
    option: `- **Later:** nothing. The agent stays waiting.`,
  },
  modify: {
    option: `- **Modify,** the question's free text, never one of its options: send the human's changes to the fork with \`SendMessage\`, and \`agent_step answered\` with \`next: running\`. It revises its work and finishes again, possibly with new questions.`,
  },
  more: {
    option: `- **More options (e):** ask again with the options below. The human typing \`e\` does the same.`,
    page: `More options (e), in a second \`AskUserQuestion\`:`,
  },
  plan: {
    ask: `**Plan.** Once no question is open, show the plan's steps from the summary, adjusted to the answers, without fetching the plan: \`agent_inject\` of a plan gives only its outline, and \`full: true\` the whole text, which the main never needs. A plan of \`none: no change asked\` has nothing to implement: recommend Close. Then ask with \`AskUserQuestion\`. The question names \`rucher report <name>\`, which prints the whole plan with each answer beside its question in a terminal, and \`rucher report <name> --edit\`, which opens the report in \`$EDITOR\`, so the human can read the plan before choosing:`,
  },
  promote: {
    option: `- **{{Kind}} next:** ask what it should do, unless the human said it, then see "Promoting an agent" in the workflow, with \`kind: {{kind}}\`.`,
    workflow: `- **{{Kind}} next:** the workflow's next step: \`agent_promote\` with \`kind: {{kind}}\`{{worktree}}, then see "Promoting an agent" in the workflow. The task stays: nothing to ask about what it does.`,
  },
  question: {
    questions: `**Questions.** \`agent_questions(name)\` lists the open ones.

- **Default, one at a time:** one \`AskUserQuestion\` call per question. Header \`Q <n>/<total>\`, question \`Question <n>/<total>: <text>\`, plus its context on a second line. Options: the recommendation first, suffixed \`(Recommended)\`, then the alternatives, then **Later**; free text stays possible. For an open question with no alternative, the options are the recommendation, "I'll answer freely" and Later. Record each answer at once with \`agent_answer(name, [{n, answer}])\`; Later records the answer \`later\`, which leaves the question open. When the human stops, the rest stays open too, and the next \`/rucher:next\` resumes at the first open question with the same numbering.
- **Text mode,** on \`--text\` or "in text": show every open question in one block, then let the human answer in one message.

  \`\`\`text
  Questions of cache (5)

  1/5: Where does the cache key live?
       Recommended: Redis (A) · Alternatives: B) local memory, C) database
  \`\`\`

  The human replies like \`1 A, 2 ok, 3 no: …, 4 later, 5 discuss\`. \`ok\`, or a question left out, accepts the recommendation; \`later\` leaves it open. Recap, then record every answer in one \`agent_answer\` call.

- **Discuss:** the question's own "Chat about this", \`discuss\` in text mode, or free text asking to talk it over. Record the answer \`discuss\`, which leaves the question open under discussion, give your view in a few lines (the stakes, the options, your recommendation), then **end your turn**, with no \`AskUserQuestion\` until the human settles it. Once settled, record the answer (or \`later\`), then \`agent_questions\` and go on at its \`next:\` line, in the same turn.`,
  },
  read: {
    ask: `The summary showed the report. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
  },
  'resume-source': {
    option: `- **Send back to {{target}}:** \`agent_step answered\` on {{target}} with \`next: running\`, then \`SendMessage\` it what to rework: it finishes again.`,
    route: `- **Send back to {{target}},** only while it is not applied: the finding joins its list of fixes;`,
  },
  spawn: {
    option: `- **Spawn {{kind}}:** launch a {{kind}} agent on this one (\`/rucher:start {{kind}} <name>\`); this agent keeps waiting for its own next action, which comes after.`,
    route: `- **{{Kind}} agent:** a new {{kind}} agent takes the finding;`,
    workflow: `- **Spawn {{kind}}:** the workflow's next step: \`agent_start\` with \`workflow_run: {{run}}\`, a name and a task{{worktree}}, plus a \`mission\` when it runs cold. Carnet takes the kind from the run, sets the target when the kind needs one and attaches the open deliverable of the step before; launch it as its \`Launch:\` line says.`,
  },
  triage: {
    triage: `\`review_findings(name)\` lists the open findings in two groups, each finding with its recommended route: the reviewer's while it still applies, else the first route that applies. **To decide** holds the findings with no decision yet, blocking first, then the ones deferred in an earlier round, marked \`deferred\`; **To route** those chosen for a fix whose route is not set. Its last line, \`next: decide\`, \`next: route\` or \`next: discuss <n>\`, names what to run, so a triage cut halfway resumes where it stopped. Triage runs in two passes, recording each answer at once with \`review_decide(name, [{n, decision, reason?, agent?, kind?}])\`. A finding deferred in this round stays out of To decide until the round ends (\`deferred this round\` in the header), so the list can be fetched again at any time.`,
    decide: `**Pass 1, what:** one question per finding to decide, one at a time by default (\`AskUserQuestion\`, header \`R <n>/<total>\`, the severity, location, text and proposed fix in the question, and \`deferred earlier\` for a deferred one):

- **Fix (Recommended),** its description naming the recommended route: record \`fix\`;
- **Ignore,** with a short reason: record \`ignored\`;
- **Later:** record \`deferred\`. The finding comes back the next time the human handles the review, which stays open; a review with only deferred findings waits last in "Waiting on you".

**Discuss** is the question's own "Chat about this", or free text asking to talk the finding over: record \`discuss\` on it, give your view in a few lines (the stakes, the options, your recommendation), then **end your turn**, with no \`AskUserQuestion\` until the human settles it. Once settled, record the outcome, then \`review_findings\` and go on at its \`next:\` line, in the same turn.`,
    route: `**Pass 2, how,** right after pass 1, for every finding to route. One \`AskUserQuestion\` lists them, each with its recommended route and, for a new agent, a short name from its location, never with a kind word; one agent per finding. Options:

- **Accept all recommended (Recommended);**
- **Choose per finding:** one question each, header \`R <n>/<total> how\`, the recommended route first;
- free text, like \`2 plan guard-git, 3 with guard-git, 4 in main, 5 ignore: <reason>\`, where \`with <name>\` joins an agent named earlier in this pass, so several findings share one agent.

The routes:

{{routes}}

A per-finding question offers the recommended route and the next ones up to four; the others go through free text. Record each route: \`sent\`, \`fixed\` (in main), or \`spawned\` with the planned \`agent\` name and its \`kind\`; a finding to route can still be \`ignored\`, with its reason.

A decided finding is refused (\`FINDING_DECIDED\`); pass \`override: true\` only to correct a mistake the human points out.

\`--text\` shows every open finding with its route in one block; the human answers both passes in one message, like \`1 fix, 2 fix implement guard-git, 3 fix with guard-git, 4 fix plan, 5 discuss, 6 later, 7 ignore: <reason>\`, where \`fix\` alone takes the recommended route, \`later\` records \`deferred\`, and \`discuss\` is recorded with the others in the same call, then discussed as above. A finding to route takes \`ok\` for its recommended route, or another route.`,
    after: `A round ends once nothing is left to decide or route. The result then lists the sent findings not delivered yet, under \`send to <target>:\`. With deferred findings left, it reads \`<name>: N deferred, stays open\`; otherwise the review is closed and \`triaged\` logged. Then:

- **Sent findings:** \`agent_step answered\` on the target with \`next: running\`, then \`SendMessage\` them to its fork: it fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** all at once after the last finding was routed: \`agent_start\` each with a one-line \`mission\` and \`attachments: [{type: 'findings', review: <review name>, n: [..]}]\`, which links the findings to it (an agent with worktree access gets its worktree first), then in a later message launch it as a fork with \`\`You are agent \`<name>\`.\`\`, the mission, and "Your contract and brief: \`agent_brief\` with your name.": the fork's start hook also gives its contract, and the brief gives the review, its target and each finding with its location and proposed fix. Never paste the findings. Choosing Fix with an agent is the human's request to launch it.

A new review of the same target can follow.`,
  },
  waves: {
    option: `- **Waves:** run the plan's steps as agents, wave by wave.`,
  },
  workflow: {
    alternatives: `Alternatives, off the workflow, behind More options (e) in a second \`AskUserQuestion\`; a promotion to another kind takes the agent out of its run:`,
    worktree: `, in a worktree when the human allows one (without it, \`WORKTREE_REQUIRED\` gives the \`git worktree add\` command), or \`worktree: false\``,
    ask: `The agent it waited on is closed. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
    back: `- **Back to {{agent}}:** the workflow's loop, round {{round}} of {{rounds}} sent back: \`agent_step answered\` on {{agent}} with \`next: running\`, then \`SendMessage\` it to review again what changed since its findings. Its next triage sends findings back while rounds are left.`,
    waiting: `Waits for {{agent}} to fix the findings it was sent, round {{round}} of {{rounds}}: once {{agent}} finishes, its own next step resumes this agent. Nothing to do here until then. Once {{agent}} is closed, this agent offers Back itself.`,
    next: `Workflow run {{run}} goes on with its next step:`,
  },
};
