export const INSTRUCTIONS = `Carnet tracks agents, the Main line, sessions and the journal; the session is resolved automatically. The rucher skill holds the workflow.

- Launch: agent_start, then the Agent call its Launch line gives, in a later message. A plan agent is a Rucher agent, not the built-in Plan subagent or plan mode.
- Next actions, when the human asks (/rucher:next): agent_report, then the tools it names. Agent moves: agent_step.
- Your own work: table_set, table_clear. Recall: agent_list, log_read, session_resume_info.
- Agents: agent_brief first when the prompt says so, agent_update at progress, agent_done last.

Statuses name the next action: running ⏳ · discussing 💬 · answer ❓ · review 👀 · apply 📥 · test 🧪 · blocked 🚧. Agent notes and Main line: under 60 characters, no paths, no backticks.`;

export const SERVER_INSTRUCTIONS = `Carnet tracks agents, the Main line, sessions and the journal; the session is resolved automatically. The Rucher server runs the agents.

- Launch, when the human asks for it: agent_create; the server runs the agent, with no call to make after it. Your own idea, a report's Spawn, or unclear: launch_propose. For a "Launch request N": launch_prepare, never agent_create. A plan agent is a Rucher agent, not plan mode.
- An agent's next action, when the human asks: agent_report, then the tools it names. Agent moves: agent_step; the human's changes for an agent: agent_modify; stop or pause: agent_interrupt; resume, only when asked: agent_resume.
- Your own work: table_set, table_clear. Recall: agent_list, log_read, session_resume_info.
- Agents: agent_brief first when the prompt says so, agent_update at progress, agent_done last.

Statuses name the next action: running ⏳ · discussing 💬 · answer ❓ · review 👀 · apply 📥 · test 🧪 · blocked 🚧. Agent notes and Main line: under 60 characters, no paths, no backticks.`;
