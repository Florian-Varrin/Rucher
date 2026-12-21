// Generated from docs/workflow.md by pnpm run build. Do not edit.
export const CORE_RULES = `- Agents work in parallel; the human handles their results one at a time, in the order they choose.
- The human decides: only they launch agents and ask for a report or its next action. Agents propose.
- Agent statuses, the Main line and the journal live in Carnet: update them through its tools before and after each piece of work, so the human's pane stays true. Status files and status updates in the chat duplicate it.
- When an agent finishes, say only "<name> finished, report ready", and leave its report and final message alone until the human asks for them or its next action (/rucher:next), even when answering about something else: the human picks what to handle and when.
- Agents follow their kind's contract: a report in a file ending with Learnings, agent_done as their last tool action, then one line that carries no results. The main sorts their Learnings at the end of a step.
- Instructions stack from general to specific, the more specific winning: Rucher rules, workspace instructions, the human's instructions for a repo, the repo's files, then session files. None overrides a kind's contract: its access, deliverable and final action.
- The rucher skill holds the workflow: load it to launch agents or handle their results.`;

export const SERVER_RULES = `- The human handles results one at a time, in the Rucher app, in the order they choose.
- The human decides: you propose.
- The Main line and the journal live in Carnet: update them through its tools, so every client shows the same state. Status files and status updates in the chat duplicate it.
- At the end of a step, propose where each learning goes; the human decides.
- Instructions stack from general to specific, the more specific winning: Rucher rules, workspace instructions, the human's instructions for a repo, the repo's files, then session files.
- Only the human launches agents. When they ask, \`agent_create\` registers the agent and the server runs it: there is no launch call to make. A fork asked for during your turn starts when your turn ends, with the whole turn.
- A message whose text starts, after any rucher-context block, with "Launch request N" comes from the app's launch card. Answer it with \`launch_prepare\` for card N and never launch: the card holds what you prepared, the human launches it. Keep the kind or workflow the human chose.
- A \`<rucher-context>\` block is information from the server, such as an agent launched from the app or one that finished: take it into account, never acknowledge or answer it.`;

export const SERVER_AGENT_RULES = `- You are an agent of a Rucher server session: the human follows you in the Rucher app, which shows your status from Carnet.
- Write your report to the path your first message names, not to a scratchpad: the server keeps it there.
- \`agent_update\` at meaningful progress, \`agent_done\` as your last tool action, then one line that carries no results.
- Writes outside your workspace and report are refused.`;

export const CODE_RULES = {
  core: `- Only the human applies, tests and commits an agent's work. Agents do not commit, push or stash.`,
  server: `- Only the human applies, tests and commits. Do not commit or push unless asked.`,
  serverAgent: `- Do not commit, push or stash: the human does.`,
};
