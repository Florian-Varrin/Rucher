export const INSTRUCTIONS = `Carnet tracks agents, the Main line, sessions, the journal and the workspace notes; the session is resolved automatically. The rucher skill holds the workflow.

- Launch: agent_start, then the Agent call its Launch line gives, in a later message. A plan agent is a Rucher agent, not the built-in Plan subagent or plan mode.
- Next actions, when the human asks (/rucher:next): agent_report, then the tools it names. Agent moves: agent_step.
- Your own work: table_set, table_clear. Recall: agent_list, log_read, session_resume_info.
- Notes: note_list before an approach; note_add and note_drop at the end of a step (main only); note_cite when one changed what you did.
- Agents: agent_brief first when the prompt says so, agent_update at progress, agent_done last.

Statuses name the next action: running ⏳ · discussing 💬 · answer ❓ · review 👀 · apply 📥 · test 🧪. Notes and Main line: under 60 characters, no paths, no backticks.`;
