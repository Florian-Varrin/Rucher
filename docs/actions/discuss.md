# discuss

An item of the agent, a finding or a question, is under discussion: the human picked "Chat about this" on its `AskUserQuestion`, or asked in free text to talk it over. Carnet holds it open, so the triage or the questions resume once it is settled, whatever the conversation in between.

<!-- next:discuss -->

**Under discussion: {{items}}.** Sum up in one line where it stood, then talk it over in plain chat, with no `AskUserQuestion`, over as many turns as the human needs. Once the human settles it, record the outcome (`review_decide` or `agent_answer`; `later` puts it off), then fetch the list again (`review_findings` or `agent_questions`) and go on at its `next:` line, in the same turn.
