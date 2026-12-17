// Generated from docs/workflow.md by pnpm run build. Do not edit.
export const CORE_RULES = `- Agents work in parallel; the human handles their results one at a time, in the order they choose.
- The human decides: only they launch agents, ask for a report or its next action, apply, test and commit. Agents propose and do not push.
- Agent statuses, the Main line and the journal live in Carnet: update them through its tools before and after each piece of work, so the human's pane stays true. Status files and status updates in the chat duplicate it.
- When an agent finishes, say only "<name> finished, report ready", and leave its report and final message alone until the human asks for them or its next action (/rucher:next), even when answering about something else: the human picks what to handle and when.
- Agents follow their kind's contract: a report in a file ending with Learnings, agent_done as their last tool action, then one line that carries no results. They do not commit, push or stash; the main sorts their Learnings at the end of a step.
- Instructions stack from general to specific, the more specific winning: Rucher rules, workspace instructions, the human's instructions for a repo, the repo's files, then session files. None overrides a kind's contract: its access, deliverable and final action.
- The rucher skill holds the workflow: load it to launch agents or handle their results.`;

export const SERVER_RULES = `- The human handles results one at a time, in the Rucher app, in the order they choose.
- The human decides: only they apply, test and commit. You propose, and do not commit or push unless asked.
- The Main line and the journal live in Carnet: update them through its tools, so every client shows the same state. Status files and status updates in the chat duplicate it.
- At the end of a step, propose where each learning goes; the human decides.
- Instructions stack from general to specific, the more specific winning: Rucher rules, workspace instructions, the human's instructions for a repo, the repo's files, then session files.`;
