# @rucher/gui

Rucher's graphical client: a Vue app over the server protocol (`@rucher/protocol`). Private, not shipped yet. Today it holds GUI v0 and the loop that lets coding agents run, drive and see the GUI in a browser.

## Layout

Three panels, each resizable by the handle between two of them (drag, or focus it and use the arrow keys, Shift for bigger steps, Home and End for the bounds; a double-click resets). The side widths are bounded and kept in `localStorage` (`src/layout/`).

- **Tree** (`src/tree/`): workspaces › sessions › agents, from `session.list` and the status view of `state.snapshot`. It is one ARIA tree with a single tab stop: arrows move, Left and Right fold, Enter selects. Each workspace's "+" (or `n` on it) opens "New session": an optional name, then Enter creates an active server session with `session.create`, as `rucher new --interface rucher` does, and selects it, its main's chat open; a refusal (a name taken) shows under the field, Esc closes. A running agent shows its activity line under it while `agent.status` says its runner works, worded from its thread like the chat's.
- **Chat** (`src/chat/`): the thread of what the tree selects in a server session, its main or one of its agents (`chat.send`, `chat.history`, `chat.interrupt`; Enter sends, Esc stops the open thread's runner). A message goes to the open thread; one starting with `@agent` goes to that agent, `@all` to the main and every agent a runner works for (`src/chat/route.ts`, `parseChatInput`), and shows in each thread it reaches. Each thread follows the `chat.*` events of its runner: text deltas, the reasoning folded with its duration, consecutive tool calls grouped in one line that keeps a failure or a pending permission visible, and a live activity line while it runs, derived from the last call or text (`src/chat/activity.ts`). Each thread has a "full / messages" toggle, messages by default on the main, full on an agent. History holds message text only, so reasoning and tools show for live turns. The lines the server gave the main (`main.context`, spec §9.5) show folded in its thread, before the message they came with; from history, those prefixed to a human message. A Claude Code session's chat is not served.
- **Pupitre** (`src/pupitre/`): the selected session's Main line, Waiting on you, Waiting on agents and Running, in the interactive mode's words (`status.ts` mirrors `@rucher/render`'s status lines) and its legend; above them, the pending permissions of the other sessions.
  - **Permissions** are resolved in place, under the main or the agent that waits on them (Allow, Deny). The main's `AskUserQuestion` shows as a question card: one choice per question (checkboxes for a multi-select), an "Other" answer, then Answer, which resolves it with `permission.resolve` `answers` (by question text, a multi-select's labels joined with commas), or Skip.
  - **Gestures**, on a server session's waiting agents: Answer opens the questions card, Triage the findings card (`src/questions/`, `src/triage/`), each a modal dialog that keeps the keyboard on the recommended choice, as `docs/actions/question.md` and `triage.md` word it. Questions go one at a time: the recommendation `(Recommended)`, the alternatives (or a free answer for an open question), Later, digits as shortcuts, a free answer, and Discuss. Triage takes pass 1, one finding at a time (Fix with its recommended route, Ignore with a reason, Later, Discuss), then pass 2: accept every recommended route, or choose per finding among the recommended route and the next ones up to four, a new agent's name proposed from the location. Once the round ends it launches the new agents the routes planned (`agent.create` with the findings attached; a worktree kind in a workspace of several repos waits for the human to pick the repo), and offers to ask the main to fix the findings routed to it, since a client's triage is not queued for the main. Discuss records `discuss`, closes the card and puts the human in the main's chat: the server tells the main which item is under discussion. An interactive session's gestures stay in its terminal.

Three more pieces:

- **Launch card** (`src/launch/`): "Launch an agent" in the top bar opens it for the selected server session: the interactive launch card in graphical form. It reads `kinds.list` and `workflows.list` for the kinds and workflows to pick, then `launch.suggest` after each change: the summary line (`name · kind · mode · harness/model · effort · ctx main`), the repo to pick when a worktree kind meets a multi-repo workspace, and for a cold launch the mission, pre-filled until the human edits it. The name comes from the task, without the words Carnet reads as a kind. `e` (outside a text field) opens the options: name, mode (fork disabled when `forkUnavailable` says why), harness, model with its source, effort. Attachments: the session agents' reports, "For the main" sections and plans, and documents by absolute path (typed, or dropped on the card when the drop carries a path). Enter (Ctrl+Enter in the mission) launches with `agent.create`, in the suggested mode, then selects the new agent; Esc closes. "Ask the main", cold only, sends `launch.suggest`'s `askMain` message to the main through the chat instead. A card can open on the next step of a workflow run (`open(session, workspace, { workflowRun })`).
- **Reference documents** (`src/references/`), under the pupitre: the selected session's documents (`ref.list`, read again when the feed moves a `reference`), detached with `ref.remove`, attached with `ref.add` from an absolute path typed or dropped anywhere on the window. A browser gives no path for a dropped file: only a drop carrying `file://` URLs (`text/uri-list`) yields paths; otherwise the GUI asks for the path.
- **Kinds and workflows editors** (`src/editors/`, spec §16), opened from the bar's "Kinds and workflows" button on the selected session's workspace, or none (built-in and user layers only); Esc closes them. The list shows each name as it resolves, with its layer. A built-in shows read-only, with "Personalize": by default the version that masks it under the same name in a layer above (`kinds.customize`, `extends: <same name>`), or a copy under another name. A user or workspace file opens in a form over its own frontmatter (`file` of `kinds.show` and `workflows.show`): each field is set in the file or left to the definition it extends, which shows what it resolves to and where from; a workflow's steps are edited as a list, merged by index with the base's when it extends one. The markdown below is the contract or the notes. Check and Save both run `check` first and show the problems in the form; Save then writes the layer and reads the list again (the server sends no event when a definition changes). A new definition picks its name and layer. Task templates come with step 1b.

State follows Carnet through the changes feed: each `changes` batch refetches `state.snapshot`, and `session.list` when a session changed.

## Platforms

Everything the host provides goes through `Platform` (`src/platform/platform.ts`): the connection to the server, starting it, notifications, opening a file in the editor, file dialogs. Only `web` exists: it connects over the dev WebSocket, or to the protocol mock with `?mock`, and its native gestures do nothing. The `tauri` implementation comes with the desktop shell.

## Dev loop

```bash
pnpm run dev:agent      # from the repo root, or pnpm --filter @rucher/gui dev:agent
```

It builds the packages the dev server needs, then starts on free ports, so each worktree has its own:

- the **dev server** (`dev/server.ts`): a real Rucher server on a temporary `RUCHER_HOME` and `CLAUDE_CONFIG_DIR`, removed at exit, seeded by `dev/seed.ts` (a workspace of two git repos, `shop-api` and `shop-web`; a Claude Code session whose agents wait on answer, apply, unblock, and one running; a server session with a reference document and a research agent launched from a client, whose launch line reaches the main with a message that then waits on a permission, with an agent waiting on questions, a reviewer on findings, its target, and a research agent waiting on a permission; a second server session whose main asks with `AskUserQuestion`), with a scripted harness instead of a model (`dev/harness.ts`). Its main streams each turn a step every 250 ms: reasoning, then the reply in deltas. A message starting with `work `, or an agent's brief, runs five tool calls first, one failing; one starting with `ask ` asks a permission for that command, as does a brief with an `ask <command>` line; one starting with `question ` asks it with `AskUserQuestion` and replies with the answer. It never echoes the `<rucher-context>` block. It keeps a transcript for `chat.history`. A WebSocket on `127.0.0.1` relays each message to the server's socket and refuses any origin but loopback. The real server opens no port;
- **Vite**, on `127.0.0.1`.

It prints the URLs, then runs until stopped:

```
seeded: http://127.0.0.1:<port>/
mocked: http://127.0.0.1:<port>/?mock
server: ws://127.0.0.1:<port>
```

`?mock` serves `@rucher/protocol`'s fixtures from inside the page (`src/mock/server.ts`): no server. It adds the fixtures' running agent to the served session, and plays resolving a permission and a scripted turn on `chat.send` (reasoning, a read, a failing command, the reply in deltas) of the main, an agent or both, `launch.suggest` and `agent.create` from the fixtures' kinds and workflows, `session.create` on an in-page session list, and `ref.*` on an in-page list; the main's first message carries a `main.context` line; and the gestures (`src/mock/gestures.ts`): the fixtures' questions and findings on two agents, an agent waiting on a permission and the main's `AskUserQuestion`.

## Real data

`dev/clone-home.ts <empty dir>` copies the user's Rucher config, Carnet and run directories (not the worktrees) into a new `RUCHER_HOME`. `RUCHER_HOME=<that dir> pnpm run dev:real` then starts, on that clone, the server as `rucher server run` does (the user's Claude Code), the relay and Vite. It never runs on the real home: the server would migrate Carnet past the installed `rucher`.

## Playwright MCP

The repo's `.mcp.json` (and `.cursor/mcp.json` for grok-build) declares one MCP server, `playwright`, run from this package's `@playwright/mcp` with `playwright-mcp.json`: Playwright's own Chromium (`channel: chromium`), an in-memory profile per run (`isolated`), requests limited to `127.0.0.1` and `localhost`. It never opens the user's Chrome, profile or extensions. `.claude/settings.json` enables it and allows the tools the loop needs: navigation, snapshot, click, typing and keys, hover, select, forms, waits, screenshots, console and network messages, tabs, close and resize. Running code in the page (`browser_evaluate`, `browser_run_code_unsafe`), uploads, drag and drop, dialogs and media emulation still ask.

Once per machine, install the browser:

```bash
pnpm --filter @rucher/gui browser:install
```

An agent then runs `pnpm run dev:agent` in the background, opens the printed URL with `browser_navigate`, reads the page with `browser_snapshot`, acts by reference (`browser_click`, `browser_type`), and takes `browser_take_screenshot`. The browser runs headless (`--headless`), so agents never open windows on the user's screen; drop the flag to watch one. Snapshots and screenshots land in `packages/gui/.playwright-mcp/` (git-ignored). With Claude Code, `ENABLE_TOOL_SEARCH` (`auto:5` or `true`) keeps the unused browser tools out of the context.

Elements carry `data-testid` and ARIA roles and labels, each button named after what it acts on: Playwright and the keyboard both rely on them. `pnpm run check` type-checks the `.vue` files with `vue-tsc`.

The browser does not test the native side (window, tray, notifications, spawning the server); that is for `tauri-driver` later, on Linux and Windows only. Chromium may render a little differently from the system WebView (WebKit on macOS and Linux).
