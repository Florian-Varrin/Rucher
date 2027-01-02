# Machine limits and tokens

## Levels

Every agent has a level, the load it is expected to put on the machine: `light` (1), `medium` (2), `heavy` (3) or `very heavy` (4). Plans and the tools say it as `load`, in words, a number being taken too; kind, agent type and preset files keep their `level` key, a number. It says how many points of the machine's [room](#room) the agent starts with; from then on its points [follow what it uses](#points-that-follow-use).

| Level | Points | Default description                                                      |
| ----- | ------ | ------------------------------------------------------------------------ |
| 1     | 1      | Light: reads and edits files.                                            |
| 2     | 2      | Medium: runs a few tests or a small build.                               |
| 3     | 4      | Heavy: keeps the application or a simulator open.                        |
| 4     | 8      | Very heavy: keeps several heavy programs open at once, or a local model. |

A level leaves out full test suites and large builds: these are [heavy commands](#heavy-commands), which reserve points of their own.

An agent takes the level said at its launch or in its launch proposal, else its plan step's, else its [preset](../presets.md)'s, else its kind's: the kind's `level` (3 for `verify`), else 1 for a read-only kind and 2 for a kind that may change code. A promotion takes the new kind's, and keeps a level given to the agent only when that one is higher.

The session and an agent that writes a plan are told the descriptions, as the [config](../config.md#the-machine) words them.

## Room

The server starts no agent without room for it: a launch, a resume, a message that would resume one, and `apply.check` all ask the same question, in every session. There is room when the points of the agent's level fit in what the running agents and [heavy commands](#heavy-commands) leave of the [total](#the-total), and no limit is passed, close or emergency: a sensor near its critical point for long enough, too little memory available, or the processors busy for too long. A computer with no temperature sensor is judged by processors and memory only. An agent that costs more than the total still starts, once nothing else holds points. `apply.check` reserves points as a heavy command does. The main conversations of sessions and the orchestrators neither wait nor take points, but their heavy commands do. The agents of terminal sessions do neither.

An agent without room waits in a queue, oldest first. A lighter one may start before an older one that does not fit, until that one has waited 10 minutes; nothing then passes it. The agent's note says that it waits and why (`waiting for room: the room is full`), whatever its status, its view carries `waitingForRoom`, and its session is told once. Agents whose turn ended with no hand-in keep their room until someone writes to them: the reason of a full room names them (`the room is full: cache waits for you`). A message to a waiting agent is `queued`, and can be withdrawn. The agent starts by itself, with what was sent to it meanwhile. The queue is kept through a server restart, in its order, with those messages.

**Starting by hand**: `agent.resume` with `force` and the agents' names starts them without room, with a `warning`. It is refused during an emergency ([`machine.brake`](../config.md#the-machine)), for as long as one still holds agents or commands frozen or pauses agents.

**What is shown**: the server words the room for the app, the terminal and the agents, in shares of the machine and never in points or level numbers: the share of the [computed limit](#the-total), in whole percents. `rucher status` and `agent_list` say `waiting for room (heavy)` on a waiting agent (`waiting for room` alone for a light or medium one); the app shows the sentence of its wait there, with `heavy` or `very heavy` beside its name. The three say `paused: board 88 °C for 25 s`, with what was measured when it was paused, on a paused one. They also show the server's current figures, the same words everywhere:

- **The room**: `70% reserved, 10% free, 20% held back · reduced, it got hot`. The shares are reserved, free, held back (the room is under its [limit](#the-total) for now) and kept free by your setting; they add up to 100, or to the limit when it is set above 100. `rucher status` has it under its clock line, `rucher server status` on its `room` line. A gauge reads `27% reserved`, or `full` when nothing is free, and is tight from 85 % of the room available now, or when something waits for room. A reduced room comes with a sentence saying that nothing is stopped and that the room comes back by itself. Until the machine is read, no share is given.
- **Each agent and command**: its share, and `heavy` from 4 points or `very heavy` from 8. An agent says why: the load it started with, more processor or memory use, less than it started with, or kept from before a pause.
- **A wait**: one sentence with the current reason, such as `Waiting for room: cache-layer and pnpm test are heavy.` or `Waiting for room: room is reduced, the machine got hot.`; the heavy ones are named only when they hold most of what is used. Agents that hold room only to wait for you are named, and not counted as running. The agent's note, its session and the load journal keep a short reason that does not change each time another agent starts. The note of a paused one keeps why it was paused.
- **Each heavy command**: whose it is, its share, whether it waits (and why) or runs, and for how long from the first minute on. The check of an apply reads `apply check of cache`, the one before a commit `check before the commit`. The app and `rucher status` list those of every session; `agent_list`, those of its session, or of its job for an orchestrator.

The real use, apart from what is reserved, is read on demand (`machine.use`): processor threads and memory, in all, by Rucher and by other programs, and for each agent and command that holds room. What is not measured is absent, and there is no split where other programs are not measured (outside Linux).

In the app, the row of a waiting or paused agent has **Start now…**, which asks `Start it without waiting? The machine may slow down or get hot.` (with the cause for a paused agent), and is absent during an emergency, for as long as one still holds agents frozen or pauses them. No model is offered it. An agent started by hand is not paused again by a [close limit](#pause-and-emergency-brake) until a limit has passed and the machine is calm again; an emergency takes it like any other.

While a limit is close, `rucher server status` says which one and its value (`sensor-a 66 °C, limit 60`: the sensor's critical point, or the limit [in force](#sensors-that-read-high) in its place), with `agents frozen`, `heavy commands frozen` (when only those of sessions or orchestrators are) or `agents paused` in an emergency, and the sentence on a [sensor that reads high](#sensors-that-read-high) when there is one. The app shows none of it, only the reason on each agent and command it holds or pauses. What gets worse shows at once; what gets better, calm included, only once it has lasted 30 seconds, except the end of a freeze.

### Points that follow use

One point is 2 processor threads kept busy or 4 GiB of memory. An agent's use is measured by both, and the one worth more points counts. It covers the agent and every program it started, such as a dev server or a browser, but not its heavy commands. The value of a point is fixed: it does not depend on `machine.points`.

- **Up**: when the agent uses more than its points for 30 seconds, it goes up one step (1, 2, 4, 8). A short peak changes nothing.
- **Down**: when what it uses fits in the step below for 2 minutes, it goes down one step. From 8 points to 1 takes 6 minutes.
- **Bounds**: a running agent holds at least 1 point and at most 8. An agent that handed in holds none.
- **Over the total**: a rise may take the points held past the total. No agent is stopped for it; none starts until there is room.
- **Going on**: an agent that starts again (a promotion, a resume) has the points of its level. One that the machine [paused](#pause-and-emergency-brake) has those it held, when they are more.
- **Not measured**: one missed reading changes nothing. After 15 seconds without one, the agent has the points of its level again, unless one of its heavy commands waits or runs. On Windows, where processes are not measured, an agent therefore keeps the points of its level.

### Heavy commands

A full test suite, end-to-end tests or a large build reserves its own points before it runs, in the same room as the agents, and gives them back when it ends. Agents, orchestrators and sessions of the server are all told to run them through [`rucher run`](../reference/cli.md#rucher-run), which says how it is written and what it leaves unchanged.

- **Points**: 4, or what the [`heavy`](../config.md#detailed-keys) list of the config says. They do not change while the command runs.
- **The agent meanwhile**: it goes down to 1 point as soon as it asks. If its other programs use more, it goes up again by the rule above.
- **Order**: heavy commands go first, then paused agents, then new ones. Among commands the oldest goes first, and no lighter one passes it. While one waits for points, no agent starts.
- **The first always starts**: when no heavy command runs, the oldest one starts even without free points, so that agents and commands never wait for each other. Only a limit passed holds it back.
- **Without `rucher run`**: an agent or a session that runs a command of the `heavy` list bare is refused, and given the exact line to run instead.
- **Start now**: a person may start a waiting command, or a waiting `apply.check`, without room: **Start now…** under it in the app (`command.start {key}`) asks to confirm, then shows a warning, as for an [agent](#room). It is not offered during an emergency, and refused if asked.
- **Pause**: closing or pausing an agent drops its command that waits, ends the one that runs and gives back everything, its own points and its commands'. Stopping the turn of an agent that handed in drops its waiting command only. An `apply.check` keeps its points until it ends, whatever becomes of its agent.
- **Hand-in**: handing in ends a command that still runs. `agent_done` is refused once, naming it: the agent ends its turn to wait for it, or hands in again without it.
- **Server restart**: a command keeps its points for as long as it goes on, but the harness ends those it left in the background when it closes. Most therefore end with the server; one may go on after a server that was killed, while its agent is still in its turn. Its agent or session is told how it ended, at once or, if it is not back yet, when it next works; one that ended without a return code was probably cut, and it is told to run it again. One that waited does not start.
- **An agent that starts while its own command runs**, as after a restart, needs 1 point, not those of its level.
- **On Windows**, the commands of Claude Code reserve nothing, and none is refused for running without `rucher run`.

### The total

The total is what the room offers now. It goes under its limit when the machine has less to give, never over it. A lower total stops no agent; it only keeps new ones from starting.

The computed limit is the real capacity of the machine: the smaller of its processor threads / 2, rounded down, and its memory in GiB / 4, rounded to the nearest whole (a machine sold with 16 or 32 GB reports a little less), never under 2. 22 threads and 61 GiB give 11, 8 threads and 15.5 GiB give 4. [`machine.points`](../config.md#the-machine) sets another limit, as a number or as a percentage of the computed one.

- **Other programs**: what runs outside Rucher, such as an editor or a browser you opened, takes its points off the machine, not off the limit. The whole machine is counted in points by processor and by memory (or as the limit, when that is more), the others' whole points are taken off each, and the smaller result is the total. With a limit of 10 on 22 threads and 61 GiB (11 and 15 points), others that keep 2 threads busy leave 10, and 8 threads leave 7. It takes a minute of lasting use, and the total goes down to the most they left during it.
- **Heat**: each heat limit passed, [close or emergency](#pause-and-emergency-brake), takes 2 points at once.
- **Back up**: 1 point for every 3 calm minutes, with no heat limit passed and other programs leaving more than the total.
- **Server restart**: a total that heat had lowered stays lowered, and comes back the same way.
- **Never under 2 points**, or the limit when that is less.
- **Not measured**: other programs are measured on Linux only, and lower nothing elsewhere. If their measure fails after they lowered the total, what they took comes back only once they are measured again; what heat took comes back as usual.

### Raising the limit

The server never goes over the limit by itself. When the limit alone keeps work waiting on a machine with plenty left, it asks you whether to raise it, with its figures.

- **When**: agents and heavy commands waited more than an hour in all over the last 7 days, since the limit last changed and since your last answer. Each one's wait counts, so two that wait 30 minutes together make an hour.
- **A change of the limit** starts the count again, however it was made: an accepted offer, the Settings screen, an edit of the file, even with the server stopped, the setting removed, or other hardware. The server keeps each limit with the date it noticed it, and compares at each reading of the machine. The same limit written another way is no change. While the config file is broken and none has loaded since the server started, or before the machine is read, nothing is counted or offered.
- **What counts**: only time with the total at its limit, processors under 60 %, more than 30 % of the memory available, and no sensor that stayed within 10 °C of its first limit for `machine.close.seconds` (a shorter peak is ignored). Time from 2 minutes before a pause or a freeze to 10 minutes after it does not count, nor do the first 10 minutes of a server, which does not know what the one before it paused.
- **The offer** is 2 points more, or what is left: up to 100 % of the computed limit when it starts under it, else up to 125 %, rounded down to whole points. None is made once that is reached, so none on a machine of 2 points.
- **The question** speaks of the maximum room in percent of the machine, as in "Raise the maximum room from 73% to 91%?". Over 100 % it says that it goes over the real capacity of the machine, so agents may reserve more than it has. It shows in each session that waited, with one notification. Accepted, it writes in `machine.points` of the global config the percentage that gives the new limit, or removes the key at 100 %, and changes nothing else there; the new limit applies at once. Refused, it writes nothing and is not asked again for 7 days, even if the limit changes meanwhile.
- **If the limit changes** meanwhile, the question goes away, as does one of an older version that goes further than an offer made now would.

The heat, memory and processor limits do not change.

### The orchestrator chooses

The server says what may run; the orchestrator of a job says which of its agents go first. It is asked only where there is something to choose between at least two of its agents:

- **Room frees up** and not all of its waiting agents fit: it picks those to start now. A pick that takes more than what is free is refused. Those not picked wait until more room is free, counted from what the question announced. They are let go before that when the pick can no longer lead to a start (none of those picked is left to start and none did, the orchestrator no longer leads them), and nothing stays held by a pick while no agent runs. An agent that no longer waits cannot be picked.
- **A limit gets close**: it puts its agents in the order to pause them. It is asked once for the episode, which ends when no limit has been passed for 2 minutes: the order holds until then, and after a brake that cut the question short the plain rule applies.
- **Paused agents go on**: it puts them in the order to resume them.

The question is a message to the orchestrator, with the state and the choices, answered with `agent_update {name, pick}`: its own name and the agents picked. It is never a waiting item of yours. Without an answer within a minute the plain rule of [room](#room) or [pause](#pause-and-emergency-brake) applies, as it does when the orchestrator is stopped or its session closed, and for every agent that no orchestrator leads.

Several jobs share the computer: the plain rule says whose turn it is, and that job's orchestrator chooses among its own agents only. A pick never moves an agent of another job. The emergency brake asks nobody: it freezes at once and drops a question about pauses.

## Out of tokens

When the account's usage limit refuses a turn, the server pauses what it stopped, by rule and without a model: the orchestrator may be out of tokens too. A warning pauses nothing, nor does a request that paid extra usage serves. A limit on one model (a weekly Opus limit, say) touches only the agents on that model. An agent whose model is not known is only paused when its own turn is refused.

- **Paused**: the agents at work, or waiting for [room](#room), are `paused: out of tokens, back at 16:50`, and keep their messages. They stay out of the room queue, so agents on other models go on. One that waits for you is left as it is. One refused after its `agent_done` ends as it would have. An orchestrator cut in its turn is paused too, and has not failed: what it had to read, your messages included, is kept and reaches it once it goes on. The session's own turn is not a failure either, and its queued messages stay.
- **No new start**: until the time the harness gave, or until the model is seen to work again, no agent or orchestrator starts on what is limited. A launch waits, paused.
- **One question** per limit for all sessions, shown in each one it stopped something in, with one notification. It says whether the tokens are back soon (within [`tokens.nearHours`](../config.md#detailed-keys), 5 by default), later, or at a time the harness does not give. It offers **Substitute**, **Wait and resume** and **Do nothing**: Substitute is recommended for a limit that ends later, Wait and resume for one that ends soon or when Substitute cannot be chosen, Do nothing when there is no time. With no time, Wait and resume is not offered. Once the tokens are seen back, it says so, and stays while something is still held.
- **A limit is over** once the model answers, calls a tool or asks a permission for a message read after it. A later refusal is another limit, asked about again. Your choice belongs to the limit you answered: what you left with Do nothing is not resumed because you wait for another.
- **Wait and resume**: kept across a server restart, and the server does not stop on idle meanwhile. At the expected time one thing goes on first: a session whose own turn was cut (told to go on, ahead of its queued messages), else a paused agent, else a cut orchestrator. If it fails, dies or shows nothing for 5 minutes, the next one is tried. Once one works, the rest go on a few at a time: sessions first, then agents through the [room](#room) queue, whatever their status, and orchestrators through their start slots. If the limit is still there, everything stays paused until the new time, without a new question; with no new time, you are asked again.
- **Substitute**: each paused agent or cut orchestrator is replaced by a new one on the equivalent model set in [`tokens.equivalents`](../config.md#detailed-keys), in the same worktree. The one it replaces is closed, and every program it started is ended, before the new one starts. The new one takes a new name (`cache-2`) and everything Carnet held: brief, unread messages, questions, findings, job step. It is also given the worktree's changes and the path of the saved conversation, to read only if needed. The old one stays listed as closed, with the earlier exchange of its threads; whoever leads the job is told the new name. The session is never replaced, its conversation cannot move: it, and an agent with no equivalent, wait for the tokens as with Wait and resume (with no time, until you act). The choice is greyed out, with the reason, when no equivalent is set, when this server cannot run its harness, or when its model is out of tokens too or may be the limited one (a limit on some models and a name whose real model is not known). A replacement refused by the same limit is not replaced again: once it has started, it waits for the expected time like the agents with no equivalent, and nothing restarts it before then on its own, a server restart included. Another limit is asked about like for any agent. One whose work is handed in is replaced only when something was asked of it since (a message, findings sent back, a thread), and is told to do only that; else it just waits. One that cannot start keeps its worktree and brief: resume it with `agent.resume`. A server that was killed, not stopped, keeps no list of the processes it had started: end what the old agent left running yourself before you choose Substitute. Rucher 0.8 runs Claude Code only, so a limit on the whole account has no substitute.
- **A session you close**, or take to a terminal, is not opened again by a limit: its own turn is no longer waited for, and its held orchestrator keeps its messages until you open the session again or resume it by hand. Stopping the server is not closing: your choice is kept. What an archived or deleted session held is let go.
- **Pausing** a job, an agent or everything [by hand](#pausing-by-hand) also covers what a limit has paused: it stays paused until you resume it, whatever you chose or choose for the limit.
- **Going on by hand**: with no answer, or after Do nothing, no paused agent, cut orchestrator or session moves, even past the expected time and across a server restart. A message you write to a cut orchestrator lifts its pause. Resume an agent with `agent.resume` (its **Start now…** button included), whatever its status: a message you send to a paused agent, a thread's included, waits for that, one that has handed in too. It then waits only for room, and is paused again if the tokens are still out, without a new question while the same limit holds.

## Pausing by hand

You, the session or a job's orchestrator (its own job only) can pause an agent: its turn is cut at once, the agent is closed, every program it had started is ended, and it is marked `paused: on request` and gives back its points. It works at work, at rest, or waiting for [room](#room), which it then leaves. An agent that handed in is not paused: only the turn it is in, to answer a message, is cut.

Only one of the three starts it again, by a resume or by a message to it (an answer or `agent_modify` included). Nothing else does: not free room, not a token limit that lifts, not a server restart, not a message it had not read when it was paused. That message is kept and reaches it once it goes on. One paused while it answered a thread first answers it: a message sent to it outside the thread starts it and waits for that answer. Resumed, it waits for [room](#room) and goes on with its conversation and worktree.

- **Tools**: `agent_interrupt` with an agent, a job or neither for all; `agent_resume` with names, or none for all that are paused or down.
- **App**: **Pause** and **Resume** on the agent's row, `/agent:pause`, `/agent:resume` (`all` included), `/job:pause` and `/job:resume` (which lifts the job's held steps too). Stopping a turn (**Pause · Alt+X** in the agent's thread, `/session:stop`) pauses too.
- **Orchestrator**: it takes no points, and pausing it [holds it](jobs.md) as stopped by hand.

## Pause and emergency brake

The server keeps its agents from taking the computer to the point where it shuts down, by rule: the brake never asks a model, and near a limit an [orchestrator](#the-orchestrator-chooses) only orders its own agents. The main conversations of sessions, the agents of terminal sessions and any program you started yourself are never touched.

A heavy command counts with its agent, and is frozen or ended with it. That of a session or an orchestrator is never ended: an emergency only freezes it, not its conversation. It stays frozen with the agents while some are paused; once none is left to pause, it is frozen 30 seconds at a time and runs a few seconds in between, for as long as the danger lasts.

**Near a limit** ([`machine.close`](../config.md#the-machine)), agents are paused one at a time: the one that costs most of what is short, as measured (memory when memory is low, else processor), then the one started last. The next one is paused only if the limit is still passed after `machine.close.seconds`. An agent whose pause would change nothing is left: one using little, such as an agent that waits for you with nothing at work. What an agent left running when it stopped without handing in counts as its cost, and is ended the same way. What a handed in agent left running, such as a dev server you may be trying, is never touched near a limit, only in an emergency.

A **pause** lets the tool call in progress end, for 2 minutes at most (no new call starts meanwhile), stops the turn, closes the agent, then ends every program it had started, the commands it left in the background included, so their ports are free. An ended command reports nothing back: the agent is told to start again what it needs. The agent is marked `paused` with its cause, gives back its points, and its session is told. A message it had not read, or sent to it meanwhile, waits with it. An agent that was answering a [thread](protocol.md#protocol) is told to answer that message once it goes on. An agent that still owes its hand-in goes on by itself, at work or not when it was paused, such as one that waited for a background command. One that waits for you (a question, a discussion, work to review) or that was stopped before the pause is not set back to work: it goes on with the next message sent to it (after a server restart, one stopped reads as down). A message it had not read is delivered once it goes on, one that had handed in included.

**In an emergency** ([`machine.brake`](../config.md#the-machine)), every agent's processes are frozen at once, where they are (`SIGSTOP`): no write is cut. After 30 seconds they run again if the danger is over. Else they are paused as above, costliest first, the others staying frozen, and they run again as soon as the machine is back under the limit. An emergency back within 3 minutes of a release is not ended by waiting: the costliest agent is then paused even if the danger is over at 30 seconds. Agents not worth pausing are frozen once, not over and over. What handed in agents left running is frozen too, and may then be ended; its session is told.

**Going on**: paused agents wait in the [room](#room) queue. They start again one at a time, once no limit has been passed for 2 minutes, and no new agent starts before them. Each continues its conversation, told why it was paused and that what it had left running is gone. `agent.resume` with `force` starts one at once, except during an emergency. One that is [paused by hand](#pausing-by-hand) meanwhile stays paused until started by hand. A pause survives a server restart. An agent that cannot go on, its folder gone or its process failing, is told at once to whoever leads its job, else to the session.

A server that stops lets go what it holds frozen. One that is killed during a freeze cannot: those processes stay frozen until a server starts again, which lets them run first thing.

The brake does not reach a running `apply.check`, nor programs left by agents of an earlier server, which are no longer followed after a restart, except heavy commands that still run: these are found again, and frozen or ended like any other. On Windows no process is measured nor frozen.

### Sensors that read high

Some sensors declare a critical point far under what they reach at work. The server notes, for each sensor, every separate time it passed its declared emergency level (`machine.brake.margin` under its critical point): once it has stayed past it for `machine.brake.seconds`, until it has stayed under it for 3 minutes. A shorter peak counts for nothing. It keeps the highest value held for that long, across restarts.

- From the third such time with no shutdown, the declared limit no longer triggers the emergency up to the highest value the sensor survived; above it, it does again. This raise stops at 105 °C and never lowers the level: a sensor whose declared emergency level is 105 °C or more keeps it. The close limit is unchanged: new agents wait and agents are paused as before.
- A computer that restarts while a sensor was past its level, or within those 3 minutes, clears what was noted of that sensor, whatever the restart was.
- Sensors that share a name are noted each on its own, by id, and ids can move at a reboot: a reboot forgets them, and no line is suggested for them.
- If what was noted cannot be written, nothing is trusted and the file is removed.
- [`machine.sensors`](../config.md#sensors) wins over all of it: a sensor it names is judged by the config and its declared limit only.
- `rucher server status` then says what was seen and the lines to put in the config, until the sensor has its own limits or is ignored. The suggestion fits what the config already holds and puts every sensor in one. The suggested `brake` is 2 °C above the highest survived, never above 105 °C; `close` is as far under it as your two margins are apart. The server never writes these limits itself.
- When the emergency lasts 3 minutes, or comes back within 3 minutes of a release, the sessions of the agents frozen, paused or waiting are told once which sensor holds it, with the same suggestion, or to add it to [`machine.ignoredSensors`](../config.md#the-machine) when no limit can be suggested.

## Machine readings

While it runs, the server reads the machine and its agents every 5 seconds. They decide the [points](#points-that-follow-use) of each agent and the [total](#the-total), whether there is [room](#room) to start an agent, and whether to [pause one](#pause-and-emergency-brake).

- **Machine**: processor use, available memory, and every temperature sensor with a believable reading, with the critical point it declares, and how long it has been past a limit. Placeholder readings (1 °C, a limit of -274 °C) are left out; a sensor with no critical point is followed only if [the config](../config.md#sensors) gives it a limit. A machine with no sensor is read for processor and memory.
- **Each agent and session**: processor and memory of its Claude Code process and everything that process started, detached processes included, and what it left running after it stopped. The server finds them through the `RUCHER_PROCESS_MARK` variable it sets on Claude Code, which children inherit. A program that erases its variables, as Chrome does, is found through its parent or the Unix session its command opened, and stays counted, and ended with its agent, once both are gone; the server looks for new programs every second for that.
- **Heavy commands**: a command that carries its own `RUCHER_COMMAND_MARK` is measured apart, and left out of its agent's or session's use, since it has [points of its own](#heavy-commands). It ends with its agent.
- **Other programs**: processor and memory of everything outside Rucher together, such as an editor, a browser you opened or tests you run in a terminal. Rucher, its app, its agents, its sessions (those in a terminal too) and all they start are never part of it. One exception: after a server restart, a browser that erased its variables and whose parents are gone counts here, since the server no longer knows which agent started it. Measured on Linux only. They lower the [total](#the-total).
- **`apply.check`**: it holds its points, but what it uses is not measured: it is part of Rucher, neither its agent's nor another program's.
- **Not counted**: a container that an agent starts through a daemon such as Docker is not its child. Programs left running by earlier agents are no longer counted once the server restarts, an update included, except heavy commands that still run: these are found again and measured.
- **Containers**: a server running inside a container, or as a service with a memory limit, reads the memory of the whole host, not of its limit.
- **macOS and Windows**: no sensor is read. On macOS processes are followed through their parents, so one that detaches before a reading is missed, and other programs are not measured. On Windows processes are not measured.

### The load journal

The server keeps 30 days of what the load did, in its [database](../reference/files-and-env.md): each wait for room, with its reasons, who held the points and the state of the machine meanwhile; each change of an agent's points or of the total, with its cause; each heavy command, with its points, its times, its return code and what it really used, to correct its `points` in the [`heavy`](../config.md#detailed-keys) list. For an `apply.check`, neither the return code nor the use is kept; on Windows, the use is not. No command or screen shows it yet.

For a heavy command, the journal also keeps the folder `rucher run` was in and, when it is certain, the code it tested: a name for everything in the agent's worktree, untracked files included and ignored ones left out, which committing those files does not change. It is kept only when it is the same at the start and at the end of the command. The command starts once the first one is read, and after 2 seconds without it, with no code kept. None is kept for a command of a session or of an agent without a worktree, for one run outside that worktree or in an ignored folder of it, for a folder outside it named by an option such as `-C`, `--dir` or `--prefix`, for a worktree holding another repository or a submodule, for a command a restarted server found again, nor when the return code may not be the command's own: a pipe, `;`, `||`, `&`, several lines, or a construct such as `!`, `if`, `$(…)` or a shell script not given as a plain `-c`. The code leaves out ignored files, such as `node_modules` and build output, and does not show a file changed then put back while the command ran: to rely on a past result, compare the whole command and its folder, not the code alone.
