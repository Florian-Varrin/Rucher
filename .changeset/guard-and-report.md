---
'@rucher/carnet': minor
'@rucher/cli': minor
---

The fork guard keeps only the checks it can make exactly: file writes outside what an agent's kind allows, and `git commit`, `push` and `stash`. A research or plan agent may commit and stash inside its sandbox, never push. Other shell writes are the contract's job: read-only agents can now run `rm`, `sed -i`, redirects or installs without a refusal, and a sandboxed agent copies a repo into its sandbox itself (`git clone`, `cp -al`).

`rucher report <name>` prints an agent's report in a terminal. For a plan agent, it prints the plan with each question beside its recommendation and the answer given; `--edit` opens the report in `$EDITOR` and `--path` prints its path. The plan validation question points to it. A `## ` heading inside a code fence no longer ends a report section, so `agent_report` and `agent_inject` read the whole plan.
