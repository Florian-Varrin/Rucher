export const INSTRUCTIONS = `Carnet holds the forks, the Main line, sessions, the journal and the workspace memory that the \`rucher\` CLI renders. The session is resolved automatically; pass \`session\` only to target another one. The workflow rules are in the system prompt and the rucher skill: load the skill before launching agents or handling their results.

Which tool, when:
- Launch: agent_start with the agent's kind (research, plan, implement, review), then launch it in a later message with Agent, subagent_type fork (or the kind's cold agent), description = the agent name, which names the task, never the kind. A plan agent is always a Rucher fork, never the built-in Plan subagent or plan mode.
- Each step of a fork's work: agent_step (answered, applying, applied, tested, committed, dropped).
- Next actions, only when the human asks (/rucher:next): agent_report, then agent_inject or agent_promote (research), agent_questions then agent_answer then agent_promote (plan), review_findings then review_decide, then review_brief for each agent started from the findings (review). review_context before launching a review.
- Main line text for work of your own: table_set, table_clear.
- Other moves: agent_update, agent_drop, queue_reorder. Recall: agent_list, log_read, session_resume_info, session_list.
- Memory: note_list before an approach, note_add and note_drop at the end of a step (main agent), note_cite when a note changed what you did.
- Session: session_new when the human names it, session_drop only when asked.
- Fork: agent_update (running, short note) at progress, agent_done last.

Statuses (the NEXT action): running ⏳ · discussing 💬 · answer ❓ · review 👀 · apply 📥 · test 🧪. Notes and table text: under 60 characters, no paths, no backticks.`;
