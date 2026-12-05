export const INSTRUCTIONS = `Carnet tracks forks, the Main line, sessions, the journal and the workspace notes. The session is resolved automatically. Load the rucher skill before launching agents or handling their results.

- Launch: agent_start (kind research, plan, implement or review; a cold agent gets a mission and attachments, never pasted context), then Agent in a later message, subagent_type fork or the kind's cold agent, description = agent name. A plan agent is a Rucher fork, never the built-in Plan subagent or plan mode.
- Fork steps: agent_step. Next actions, only when the human asks (/rucher:next): agent_report, then the kind's tools.
- Main line for your own work: table_set, table_clear. Recall: agent_list, log_read, session_resume_info.
- Notes: note_list before an approach; note_add, note_drop at the end of a step (main only); note_cite when one changed what you did.
- Agents: agent_brief first when the prompt says so, agent_update at progress, agent_done last.

Statuses name the NEXT action: running ⏳ · discussing 💬 · answer ❓ · review 👀 · apply 📥 · test 🧪. Notes and Main line: under 60 characters, no paths, no backticks.`;
