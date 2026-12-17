# inject

Feeds the agent's deliverable to the main, as is or summarized. It never closes the agent: Close is its own step.

<!-- next:option -->

- **Inject:** `agent_inject(name, echo: false)` when the summary already showed the whole section ("For the main", or a plan's outline), else `agent_inject(name)`. "Inject all of <name>" passes `full: true` without `echo: false`. Confirm in one line: `<name> injected (<n> lines).`
- **Inject and summarize:** `agent_inject(name)` returns the whole section, which the summary may have cut. Then write the human a summary of at most 10 lines: the answer or findings, the ranked options with their trade-offs, and the decision now theirs, with a recommendation. Read another section with `agent_inject(name, section)` only when the default one lacks what the summary needs; "inject all of <name> and summarize" passes `full: true`.

<!-- next:steps -->

**After an inject,** the agent stays open: ask with `AskUserQuestion` whether to **Close (Recommended)** it (`agent_step dropped` with note `injected`, which removes its sandbox) or keep it for **Later**.

<!-- next:route -->

- **In main:** the main agent makes the fix;
