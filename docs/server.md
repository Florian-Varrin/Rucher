# The Rucher server

The Rucher server is a background process that runs sessions itself, instead of Claude Code's terminal. It drives each session's main agent through the Claude Agent SDK, on your own Claude Code and login, and serves every client over a local socket: the CLI and the GUI. This is a preview: a server session has a main agent, the Carnet tools, the agents it launches and a deny-only guard, with Claude Code's own permission system deciding what is asked, and its main is told what happened without it; the decider and autonomy come later.

- [Start, stop and sessions](server/sessions.md): starting and stopping the server, what a server session is and may do, the next message suggestion.
- [Agents](server/agents.md): how the server runs agents and talks with them, stopped agents.
- [Machine limits and tokens](server/limits.md): levels, room, running out of tokens, pause and emergency brake, sensors and machine readings.
- [Protocol](server/protocol.md): the methods and events clients use.
- [Job steps](server/jobs.md): job steps, reviews, verify steps, starting the steps, the end of a job.
- [Who decides](server/who-decides.md): who decides a gesture, permissions, pushing.
- [Applying](server/applying.md): applying an agent’s work, blocked applies, what an apply writes.
- [What the main is told](server/main-session.md): what the main is told and reads of a job, waking the session.
