# Briefs and references

A fork sees the conversation. A cold agent (the `research` agent launched with `--cold`, every `review`) does not, so it starts from a **brief**: what the main agent asks of it, plus what the main attaches **by reference**. The main never pastes a report, a spec or a list of findings into a prompt. Carnet assembles the brief, and the agent reads it with `agent_brief`. The text goes from Carnet to the agent and never through the main's context.

## What is asked, and the attachments

Every agent's brief has the same parts, whether it comes from a plan step, a launch, a launch proposal, a preset or a promotion. The writing rule, given to whoever writes one, is to say the goal, why, and how one sees it is done, with no steps to follow. The main passes them to `agent_start` or `agent_create`:

- **`mission`:** the goal, a few lines in the main's words. It is required for a cold agent (`MISSION_REQUIRED`). A launch that only gives a mission gets it as its goal, and nothing else is asked.
- **`why`** and **`done`**, optional: the reason, with what the discussion settled or ruled out, and how one sees it is finished.
- **`budget`**, optional (`600k, 4h`: a count of tokens, a time, or both; `budget: {tokens, timeout}` over the server protocol): shown in the brief's resources line in place of `autonomy.budget`. They are not enforced.
- **`attachments`:** what the agent starts from. Agents are named, and Carnet stores their id, so a later agent with the same name never changes a brief.

| Attachment                                        | In the brief                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| `{type: 'doc', path, lines?}`                     | a text document, stored as a reference of this agent (below)      |
| `{type: 'ref', id, lines?}`                       | a reference already recorded (below)                              |
| `{type: 'deliverable', agent, section: 'plan'}`   | that agent's plan as answered, each question beside its answer    |
| `{type: 'deliverable', agent, section: 'report'}` | the path and size of that agent's report                          |
| `{type: 'for_main', agent}`                       | the "For the main" section of that agent's report                 |
| `{type: 'findings', review, n: [..]}`             | those findings, with the review's target; links them to the agent |

The brief also always holds:

- the **session's reference documents** (below);
- for a **review**, its target: the task, report, worktree, base commit, kept plan and answered questions of the implement agent, or the main range.

An agent launched for a step of a job's plan reads the step's brief: its goal, why, done, budget and `refs`. A review, a verify or a fix about a step, whether the plan, a loop, a promotion, findings or a launch by hand starts it, also gets that step's `refs`, from the plan in force; a review of the job gets the refs of all its steps, and a verify, or a review of a `main:` range, those of the steps in its `deps` with what each is about. What the launch names is joined, without doubles. A ref that is an absolute path is a document, `path:10-40` for chosen lines; any other one is listed as written. A piece gone from the spec is shown as missing and never blocks the launch.

A promotion keeps the why and the budget, and a plan step's goal and refs: a new agent gets them, and one that continues reads the goal as its former one. `done` belongs to its goal: a promotion gives a new one, or none; when it keeps the former mission, the former `done` stays beside it.

**Content or path.** A document attached to an agent, or named by its step, is pasted into the brief when it is at most 4 kB, up to 16 kB per brief; a bigger one is given as its title, path and size, and the agent reads it. Chosen `lines` (`10` or `10-40`) are pasted from a file of up to 1 MB, within the 16 kB; the brief says when the file ends before them. Only UTF-8 text is pasted, and never a `.env*`, `*.env`, `*.pem`, `*.key` or `id_*` file: those are given by path. The session's documents and agents' reports are only named. What no longer resolves (a deleted file, a closed agent without that section) shows as `(missing)` instead of failing. The first read of a brief logs `briefed` in the journal.

## Reference documents

A reference is a text document (a spec, a ticket, a mockup in HTML) attached by path. A Markdown file is titled by its first heading, any other by its file name, and is taken in any encoding; another file that is binary or not UTF-8 is refused. Carnet stores the file's real path, or, under the run directory, the run directory's own spelling of it, and reads the file live, so an edit shows in the next brief. A rename or merge rewrites that path with the run directory.

- `rucher ref add <file>…` attaches documents to the current session: every agent's brief lists them, and each session start lists them (title, path and size), at most ten.
- `rucher ref add <file> --agent <name>` attaches one to an open agent only, like a `doc` attachment at its start.
- `rucher ref list` shows them, `rucher ref remove <number|path>` detaches one; it stays in the history (`--all`).
- `ref_list` gives the same list to the main agent and to agents.

When two sessions are merged, the documents follow, and a document both had is kept once.
