// Generated from docs/actions/*.md by pnpm run build. Do not edit.
export const NEXT_ACTIONS: Record<string, Record<string, string>> = {
  apply: {
    ask: `The summary showed what was done. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
    nothing: `**Nothing to apply:** the agent ended with no change and no commit in its worktree. Say so in the question.`,
    resume: `- **Resume:** \`agent_step answered\` with \`next: running\`, then \`SendMessage\` the answers to the agent (\`agent_questions\` lists them): it goes on with its task.`,
    resume_server: `- **Resume:** \`agent_modify\` with the answers (\`agent_questions\` lists them): the server sends them to the agent, which goes on with its task.`,
    option: `- **Apply:** the steps under "Apply" below.`,
    steps: `**Apply:** the work lands uncommitted in the main repo, where the human tests it.

1. \`agent_step applying\`. It warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.
2. Diff the worktree (\`git add -N\` for new files) and \`git apply -3\` it into the main repo, uncommitted; resolve conflicts.
3. Run typecheck and tests in the main repo, and audit the comments.
4. Present the check results, how to test, the open questions with recommendations, and a one-line commit message; the summary already showed what was done.
5. \`agent_step applied\`: the agent moves to 🧪 test, first in "Waiting on the user". \`tested\` is optional: it logs the test and keeps the agent on test until the commit.

**A conflict you can't resolve:** revert the partial apply, \`agent_step answered\` with \`next: running\` and note \`conflict\`, then \`SendMessage\` the fork the new base: it rebases and finishes again.`,
    steps_server: `**Apply:** the work lands uncommitted in the main repo, where the human tests it.

1. \`agent_apply\` with the agents, in the order to apply. The server applies them, runs \`apply.check\` and moves each to 🧪 test, and answers one line per agent.
2. Tell the human what each line says, how to test, the open questions with recommendations and the one-line commit message.

A blocked apply waits for the human's choice in their waiting list: give them the choices, never resolve it by hand.`,
    now: `**Deliver commit:** this agent goes up to the commit. Instead of step 5, ask with \`AskUserQuestion\`:

- **Commit now (Recommended):** with the report's commit message (free text can change it), after checking the branch; then \`agent_step committed\` with the sha: it closes, and Carnet removes its worktree and its branch; then sort its Learnings ([Memory](../workflow.md#memory)).
- **Test first:** \`agent_step applied\`: it moves to 🧪 test, and Commit comes once tested.`,
    now_server: `**Deliver commit:** this agent goes up to the commit. Once applied, ask with \`AskUserQuestion\`:

- **Commit now (Recommended):** with the report's commit message (free text can change it), after checking the branch; then \`agent_step committed\` with the sha: it closes, and Carnet removes its worktree and its branch; then sort its Learnings ([Memory](../workflow.md#memory)).
- **Test first:** it stays on 🧪 test, and Commit comes once tested.`,
    commit: `**Tested:** the human has tested the applied work. Ask with \`AskUserQuestion\`:

- **Commit (Recommended):** with the report's commit message (free text can change it), after checking the branch; then \`agent_step committed\` with the sha: it closes, and Carnet removes its worktree and its branch; then sort its Learnings ([Memory](../workflow.md#memory)).
- **Not yet:** it stays on test.`,
  },
  blocked: {
    blocked: `**Blocked by its environment: {{cause}}.** Show the human the cause and what the agent tried (the report's Blocked section). Fixing the environment is the human's call: propose the fix, and never work around it in the agent's place. Then ask with \`AskUserQuestion\`:

- **Resume (Recommended)**, once the environment is fixed: \`agent_step answered\` (it moves back to running), then \`SendMessage\` the agent that the environment is fixed and to go on where it stopped.
- **Close:** \`agent_step dropped\` with the cause as its note.
- **Later:** nothing. The agent stays blocked.

Modify is the question's free text: \`agent_step answered\`, then \`SendMessage\` the human's changes with the fix.`,
    blocked_server: `**Blocked by its environment: {{cause}}.** Show the human the cause and what the agent tried (the report's Blocked section). Fixing the environment is the human's call: propose the fix, and never work around it in the agent's place. Then ask with \`AskUserQuestion\`:

- **Resume (Recommended)**, once the environment is fixed: \`agent_step answered\`: it moves back to running, and the server tells it the environment is fixed and to go on where it stopped.
- **Close:** \`agent_step dropped\` with the cause as its note.
- **Later:** nothing. The agent stays blocked.

Modify is the question's free text: \`agent_step answered\` with the human's changes as \`note\`: the server sends them with the fix.`,
  },
  close: {
    option: `- **Close:** \`agent_step dropped\` with a short note. Its report stays readable, and its sandbox is removed.`,
  },
  deliver: {
    keep: `This agent's deliver stops at its worktree: nothing is applied or committed, and its branch stays (\`rucher sessions clean\` keeps it). The summary showed what was done. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
    option: `- **Commit on its branch:** the steps under "Commit on its branch" below.`,
    commit: `This agent's work goes on its own branch {{branch}}, never applied in the main repo. The summary showed what was done. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
    steps: `**Commit on its branch:**

1. Run typecheck and tests in the worktree \`{{worktree}}\`, and audit the comments.
2. Present the check results, how to test, and the report's one-line commit message.
3. Check \`git -C {{worktree}} branch --show-current\` gives {{branch}}, then \`git -C {{worktree}} add -A\` and \`rucher report {{agent}} --commit-message | git -C {{worktree}} commit -F -\`. A message the human changed goes on stdin the same way, never inside the command line.
4. \`agent_step committed\` with the sha, and sort its Learnings ([Memory](../workflow.md#memory)). At level \`commit\` the agent closes and the branch stays for the human; at level \`pr\` it waits for the push.`,
    push: `{{agent}} is committed on its own branch {{branch}}. Ask with \`AskUserQuestion\`, the branch and the base {{base}} in the question:

- **Push and open the PR (Recommended):** both steps below.
- **Push only:** step 1; the PR comes at the next \`/rucher:next\`.
- **Not yet:** it stays waiting.

1. \`git -C {{worktree}} push -u origin {{branch}}\`, then \`agent_step pushed\`.
2. \`rucher report {{agent}} --pr-body | gh pr create --base {{base}} --head {{branch}} --title "$(rucher report {{agent}} --commit-message)" --body-file -\`, then \`agent_step pr\` with the PR URL as \`link\`: the agent closes. Give the human the URL.`,
    pr: `The branch {{branch}} of {{agent}} is pushed. Ask with \`AskUserQuestion\`, the branch and the base {{base}} in the question:

- **Open the PR (Recommended):** \`rucher report {{agent}} --pr-body | gh pr create --base {{base}} --head {{branch}} --title "$(rucher report {{agent}} --commit-message)" --body-file -\`, then \`agent_step pr\` with the PR URL as \`link\`: the agent closes. Give the human the URL.
- **Not yet:** it stays waiting.`,
  },
  discuss: {
    discuss: `**Under discussion: {{items}}.** Sum up in one line where it stood, then talk it over in plain chat, without \`AskUserQuestion\`, over as many turns as the human needs. Once settled, record the outcome (\`review_decide\` or \`agent_answer\`; \`later\` puts it off), fetch the list again (\`review_findings\` or \`agent_questions\`) and go on at its \`next:\` line.`,
  },
  inject: {
    option: `- **Inject:** \`agent_inject(name, echo: false)\` when the summary already showed the whole section ("For the main", or a plan's outline), else \`agent_inject(name)\`; "inject all of <name>" passes \`full: true\`. Confirm in one line: \`<name> injected (<n> lines).\`
- **Inject and summarize:** \`agent_inject(name)\` returns the whole section, which the summary may have cut; then give the human at most 10 lines: the answer or findings, the ranked options with their trade-offs, and the decision now theirs, with a recommendation. Another section (\`agent_inject(name, section)\`) only when the default lacks what the summary needs.`,
    steps: `**After an inject,** the agent stays open: ask with \`AskUserQuestion\` whether to **Close (Recommended)** it (\`agent_step dropped\` with note \`injected\`, which removes its sandbox) or keep it for **Later**.`,
    route: `- **In main:** the main agent makes the fix;`,
  },
  later: {
    option: `- **Later:** nothing. The agent stays waiting.`,
    after: `- **Later, after {{agent}}:** \`agent_step later_after\` with \`after: {{agent}}\`. The agent waits until {{agent}} has handed in or closed, then comes back first.`,
  },
  modify: {
    option: `- **Modify** (the question's free text): \`agent_step answered\` with \`next: running\`, then \`SendMessage\` the human's changes to the fork. It revises its work and finishes again, possibly with new questions.`,
    option_server: `- **Modify** (the question's free text): \`agent_modify\` with the human's changes: the server sends them to the agent, which revises its work and finishes again, possibly with new questions.`,
  },
  more: {
    option: `- **More options (e):** ask again with the options below. The human typing \`e\` does the same.`,
    page: `More options (e), in a second \`AskUserQuestion\`:`,
  },
  plan: {
    approve: `- **Approve the {{steps}} steps:** one agent per step. You have no tool for it: the human picks it on the item waiting in Rucher; say so.`,
    split: `- **Split it into steps, one agent each:** \`agent_modify\` {{agent}} with this text:
  {{message}}`,
    unsplit: `- **One agent per step is not possible:** {{agent}} cannot be resumed to write the \`steps\` block. Say so; a new plan agent can write it.`,
    ask: `**Plan.** Once no question is open, show the plan's steps from the summary, adjusted to the answers; the summary is enough, so don't fetch the plan. A plan of \`none: no change asked\` has nothing to implement: recommend Close. Then ask with \`AskUserQuestion\`, naming \`rucher report <name>\` (the whole plan with each answer beside its question) and \`rucher report <name> --edit\` (opens it in \`$EDITOR\`) for a human who wants to read it first:`,
  },
  promote: {
    option: `- **{{Kind}} next:** ask what it should do, unless the human said it, then see "Promoting an agent" in the workflow, with \`kind: {{kind}}\`.`,
    option_server: `- **{{Kind}} next:** ask what it should do, unless the human said it, then \`agent_promote\` with \`kind: {{kind}}\`, plus \`cold: true\` and a \`mission\` only to start a new agent: otherwise the server continues the same one.`,
    workflow: `- **{{Kind}} next:** the workflow's next step: \`agent_promote\` with \`kind: {{kind}}\`{{worktree}}, then see "Promoting an agent" in the workflow. The task stays: nothing to ask about what it does.`,
    workflow_server: `- **{{Kind}} next:** the workflow's next step: \`agent_promote\` with \`kind: {{kind}}\`{{worktree}}: the server continues it. The task stays: nothing to ask about what it does.`,
    route: `- **Promote to {{kind}},** the finding is kept for the promoted agent to fix, in {{target}}'s worktree: record \`promoted\`;`,
  },
  question: {
    questions: `**Questions.** \`agent_questions(name)\` lists the open ones.

- **One at a time** (default): one \`AskUserQuestion\` per question, header \`Q <n>/<total>\`, question \`Question <n>/<total>: <text>\` with its context on a second line. Options: the recommendation suffixed \`(Recommended)\`, the alternatives, then **Later**; for an open question with no alternative, the recommendation, "I'll answer freely" and Later. Record each answer at once with \`agent_answer(name, [{n, answer}])\`, so a stop halfway loses nothing; \`later\` leaves a question open, and the next \`/rucher:next\` resumes at the first open one.
- **Text mode** (\`--text\`, "in text"): every open question in one block, answered in one message.

  \`\`\`text
  Questions of cache (5)

  1/5: Where does the cache key live?
       Recommended: Redis (A) · Alternatives: B) local memory, C) database
  \`\`\`

  The human replies like \`1 A, 2 ok, 3 no: …, 4 later, 5 discuss\`; \`ok\` or a question left out accepts the recommendation. Recap, then record every answer in one \`agent_answer\` call.

- **Discuss** (the question's "Chat about this", \`discuss\`, or free text asking to talk it over): record the answer \`discuss\`, give your view in a few lines (stakes, options, recommendation), then end your turn without \`AskUserQuestion\` until the human settles it. Then record the answer, call \`agent_questions\` and go on at its \`next:\` line.`,
  },
  read: {
    ask: `The summary showed the report. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
  },
  'resume-source': {
    option: `- **Send back to {{target}}:** \`agent_step answered\` on {{target}} with \`next: running\`, then \`SendMessage\` it what to rework: it finishes again.`,
    option_server: `- **Send back to {{target}}:** \`agent_step answered\` on {{target}} with \`next: running\` and what to rework as \`note\`: the server sends it the note, and it finishes again.`,
    route: `- **Send back to {{target}},** only while it is not applied: the finding joins its list of fixes;`,
    workflow: `- **Send back to {{target}}:** round {{round}} of {{rounds}}, \`agent_step sent_back\` on {{agent}}, with what to rework as \`note\` when the human adds something. It returns the message for {{target}}, which is back at work: \`SendMessage\` it that message. {{agent}} waits on {{target}}, then the loop goes on.`,
    workflow_server: `- **Send back to {{target}}:** round {{round}} of {{rounds}}, \`agent_step sent_back\` on {{agent}}, with what to rework as \`note\` when the human adds something: the server sends {{target}} the report and the note, and {{agent}} waits on it.`,
  },
  spawn: {
    option: `- **Spawn {{kind}}:** launch a {{kind}} agent on this one (\`/rucher:start {{kind}} <name>\`); this agent keeps waiting for its own next action, which comes after.`,
    option_server: `- **Spawn {{kind}}:** a {{kind}} agent on this one: \`launch_propose\` with \`kind: {{kind}}\`, a name, a task, this agent as \`target\` when the kind takes one, and a \`mission\` when it runs cold; the human launches the proposal. This agent keeps waiting for its own next action, which comes after.`,
    route: `- **{{Kind}} agent:** a new {{kind}} agent takes the finding;`,
    workflow: `- **Spawn {{kind}}:** the workflow's next step: \`agent_start\` with \`workflow_run: {{run}}\`, a name and a task{{worktree}}, plus a \`mission\` when it runs cold. Carnet takes the kind from the run, sets the target when the kind needs one and attaches the open deliverable of the step before; launch it as its \`Launch:\` line says.`,
    workflow_server: `- **Spawn {{kind}}:** the workflow's next step: \`agent_create\` with \`workflow_run: {{run}}\`, a name and a task{{worktree}}, plus a \`mission\` when it runs cold. Carnet takes the kind from the run, sets the target when the kind needs one and attaches the open deliverable of the step before; the server runs it.`,
    job: `- **Spawn {{kind}}:** the job's next step: \`agent_start\` with \`job: {{run}}\`, \`kind: {{kind}}\`, a name and a task{{worktree}}, plus a \`mission\` when it runs cold. Carnet sets the target when the kind needs one and attaches the open deliverable of the step before; launch it as its \`Launch:\` line says.`,
    job_server: `- **Spawn {{kind}}:** the job's next step: \`agent_create\` with \`job: {{run}}\`, \`kind: {{kind}}\`, a name and a task{{worktree}}, plus a \`mission\` when it runs cold. Carnet sets the target when the kind needs one and attaches the open deliverable of the step before; the server runs it.`,
  },
  triage: {
    triage: `\`review_findings(name)\` lists the open findings, each with its recommended route: **To decide** (no decision yet, blocking first, then those deferred in an earlier round) and **To route** (chosen for a fix, route not set). Its last line, \`next: decide\`, \`next: route\` or \`next: discuss <n>\`, says where to go on, so a triage cut halfway resumes where it stopped. Record each answer as it comes with \`review_decide(name, [{n, decision, reason?, agent?, kind?}])\`.`,
    decide: `**Pass 1, what:** one \`AskUserQuestion\` per finding to decide (header \`R <n>/<total>\`; the severity, location, text and proposed fix; \`deferred earlier\` when it was), so the human weighs each on its own:

- **Fix (Recommended),** its description naming the recommended route: record \`fix\`;
- **Ignore,** with a short reason: record \`ignored\`;
- **Later:** record \`deferred\`; it comes back next time and the review stays open.

**Discuss** (the question's "Chat about this", or free text asking to talk it over): record \`discuss\`, give your view in a few lines (stakes, options, recommendation), then end your turn without \`AskUserQuestion\` until the human settles it. Then record the outcome, call \`review_findings\` and go on at its \`next:\` line.`,
    route: `**Pass 2, how,** for the findings to route: one \`AskUserQuestion\` listing each with its recommended route and, for a new agent, a short name from its location, without a kind word. Options:

- **Accept all recommended (Recommended);**
- **Choose per finding:** one question each, header \`R <n>/<total> how\`, the recommended route first and the next ones up to four;
- free text, like \`2 plan guard-git, 3 with guard-git, 4 in main, 5 ignore: <reason>\`, where \`with <name>\` joins an agent named earlier in this pass.

The routes:

{{routes}}

Record each route: \`sent\`, \`fixed\` (in main), \`promoted\` (the reviewer keeps it), or \`spawned\` with the planned \`agent\` name and \`kind\`; or \`ignored\`, with its reason. A decided finding is refused (\`FINDING_DECIDED\`): \`override: true\` is only for a mistake the human points out.

\`--text\` shows every open finding with its route in one block, and the human answers both passes in one message, like \`1 fix, 2 fix implement guard-git, 3 fix with guard-git, 4 fix plan, 5 discuss, 6 later, 7 ignore: <reason>\`: \`fix\` alone takes the recommended route, \`ok\` accepts a route to set, and \`discuss\` is recorded with the others, then discussed as above.`,
    after: `The round ends once nothing is left to decide or route. The result lists the sent findings not delivered yet under \`send to <target>:\`, and says whether the review stays open on deferred findings or is closed. Then:

- **Sent findings:** \`agent_step answered\` on the target with \`next: running\`, then \`SendMessage\` them to its fork: it fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** once every finding is routed: \`agent_start\` each with a one-line \`mission\` and \`attachments: [{type: 'findings', review: <review name>, n: [..]}]\` (a worktree first when it needs one), then in a later message launch it as a fork with \`\`You are agent \`<name>\`.\`\`, the mission, and "Your contract and brief: \`agent_brief\` with your name.". The brief carries the findings, so the prompt does not paste them. Choosing Fix with an agent is the human's request to launch it.`,
    after_server: `The round ends once nothing is left to decide or route. The result lists the findings sent under \`sent to <target>:\`, and says whether the review stays open on deferred findings or is closed. Then:

- **Sent findings:** nothing to do: the server sent them to the target, which fixes them and finishes again.
- **In main:** fix them one at a time.
- **New agents,** once every finding is routed: \`agent_create\` each with a one-line \`mission\` and \`attachments: [{type: 'findings', review: <review name>, n: [..]}]\`; the server runs it, and its brief carries the findings. Choosing Fix with an agent is the human's request to launch it.`,
    promote: `The triage kept findings for {{agent}} to fix itself: \`agent_promote\` {{agent}} with \`kind: {{kind}}\`, then see "Promoting an agent" in the workflow. It works in {{target}}'s worktree, and its brief lists the findings it kept.`,
    promote_server: `The triage kept findings for {{agent}} to fix itself: \`agent_promote\` {{agent}} with \`kind: {{kind}}\`: the server continues it in {{target}}'s worktree, and its brief lists the findings it kept.`,
  },
  waves: {
    option: `- **Waves:** the plan's steps are approved by the human, from what waits on them: no call to make.`,
  },
  workflow: {
    alternatives: `Alternatives, off the workflow, behind More options (e) in a second \`AskUserQuestion\`; a promotion to another kind takes the agent out of its run:`,
    worktree: `, in a worktree when the human allows one (without it, \`ISOLATION_REQUIRED\` gives the \`git worktree add\` command), or \`isolated: false\``,
    worktree_server: `, in a worktree the server makes (\`repo\` names it when the workspace has several repos), or \`isolated: false\` when the human wants none`,
    ask: `The agent it waited on is closed. Ask with \`AskUserQuestion\`, unless the human's words already chose:`,
    back: `- **Back to {{agent}}:** the workflow's loop, round {{round}} of {{rounds}} sent back: \`agent_step answered\` on {{agent}} with \`next: running\`, then \`SendMessage\` it to check again what changed since its work was sent back. It sends work back again while rounds are left.`,
    back_server: `- **Back to {{agent}}:** the workflow's loop, round {{round}} of {{rounds}} sent back: \`agent_step answered\` on {{agent}} with \`next: running\`: the server has it check again what changed since its work was sent back. It sends work back again while rounds are left.`,
    waiting: `Waits for {{agent}} to rework what it was sent, round {{round}} of {{rounds}}: once {{agent}} finishes, its own next step resumes this agent. Nothing to do here until then. Once {{agent}} is closed, this agent offers Back itself.`,
    next: `Workflow run {{run}} goes on with its next step:`,
    next_job: `Job {{run}} goes on with its next step:`,
  },
};
