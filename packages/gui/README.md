# @rucher/gui

Rucher's graphical client: a Vue app over the server protocol (`@rucher/protocol`). Private, not shipped yet. Today it holds GUI v0 and the loop that lets coding agents run, drive and see the GUI in a browser.

## Layout

Three panels, each resizable by the handle between two of them (drag, or focus it and use the arrow keys, Shift for bigger steps, Home and End for the bounds; a double-click resets). The side widths are bounded and kept in `localStorage` (`src/layout/`).

- **Tree** (`src/tree/`): workspaces › sessions › agents, from `session.list` and the status view of `state.snapshot`. It is one ARIA tree with a single tab stop: arrows move, Left and Right fold, Enter selects. A running agent shows its `agent.status` activity line under it.
- **Chat** (`src/chat/`): the selected session's main, for a server session only (`chat.send`, `chat.history`, `chat.interrupt`; Enter sends, Esc stops). Its thread follows the `chat.*` events: text deltas, the reasoning folded with its duration, consecutive tool calls grouped in one line that keeps a failure or a pending permission visible, and a live activity line while the main runs, derived from the last call or text. Each thread has a "full / messages" toggle, messages by default on the main. History holds message text only, so reasoning and tools show for live turns. An agent's thread and a Claude Code session's chat are not served.
- **Pupitre** (`src/pupitre/`): the pending permission questions of every session, then the selected session's Main line, Waiting on you, Waiting on agents and Running, in the interactive mode's words (`status.ts` mirrors `@rucher/render`'s status lines) and its legend.

State follows Carnet through the changes feed: each `changes` batch refetches `state.snapshot`, and `session.list` when a session changed.

## Platforms

Everything the host provides goes through `Platform` (`src/platform/platform.ts`): the connection to the server, starting it, notifications, opening a file in the editor, file dialogs. Only `web` exists: it connects over the dev WebSocket, or to the protocol mock with `?mock`, and its native gestures do nothing. The `tauri` implementation comes with the desktop shell.

## Dev loop

```bash
pnpm run dev:agent      # from the repo root, or pnpm --filter @rucher/gui dev:agent
```

It builds the packages the dev server needs, then starts on free ports, so each worktree has its own:

- the **dev server** (`dev/server.ts`): a real Rucher server on a temporary `RUCHER_HOME` and `CLAUDE_CONFIG_DIR`, removed at exit, seeded by `dev/seed.ts` (a Claude Code session whose agents wait on answer, apply, unblock, and one running; a server session whose main waits on a permission), with a scripted harness instead of a model (`dev/harness.ts`). Its main streams each turn a step every 250 ms: reasoning, then the reply in deltas. A message starting with `work ` runs five tool calls first, one failing; one starting with `ask ` asks a permission for that command. It keeps a transcript for `chat.history`. A WebSocket on `127.0.0.1` relays each message to the server's socket and refuses any origin but loopback. The real server opens no port;
- **Vite**, on `127.0.0.1`.

It prints the URLs, then runs until stopped:

```
seeded: http://127.0.0.1:<port>/
mocked: http://127.0.0.1:<port>/?mock
server: ws://127.0.0.1:<port>
```

`?mock` serves `@rucher/protocol`'s fixtures from inside the page (`src/mock/server.ts`): no server. It plays resolving a permission, and a scripted turn of the main on `chat.send` (reasoning, a read, a failing command, the reply in deltas).

## Playwright MCP

The repo's `.mcp.json` (and `.cursor/mcp.json` for grok-build) declares one MCP server, `playwright`, run from this package's `@playwright/mcp` with `playwright-mcp.json`: Playwright's own Chromium (`channel: chromium`), an in-memory profile per run (`isolated`), requests limited to `127.0.0.1` and `localhost`. It never opens the user's Chrome, profile or extensions. `.claude/settings.json` enables it and allows the tools the loop needs: navigation, snapshot, click, typing and keys, hover, select, forms, waits, screenshots, console and network messages, tabs, close and resize. Running code in the page (`browser_evaluate`, `browser_run_code_unsafe`), uploads, drag and drop, dialogs and media emulation still ask.

Once per machine, install the browser:

```bash
pnpm --filter @rucher/gui browser:install
```

An agent then runs `pnpm run dev:agent` in the background, opens the printed URL with `browser_navigate`, reads the page with `browser_snapshot`, acts by reference (`browser_click`, `browser_type`), and takes `browser_take_screenshot`. The browser runs headless (`--headless`), so agents never open windows on the user's screen; drop the flag to watch one. Snapshots and screenshots land in `packages/gui/.playwright-mcp/` (git-ignored). With Claude Code, `ENABLE_TOOL_SEARCH` (`auto:5` or `true`) keeps the unused browser tools out of the context.

Elements carry `data-testid` and ARIA roles and labels, each button named after what it acts on: Playwright and the keyboard both rely on them. `pnpm run check` type-checks the `.vue` files with `vue-tsc`.

The browser does not test the native side (window, tray, notifications, spawning the server); that is for `tauri-driver` later, on Linux and Windows only. Chromium may render a little differently from the system WebView (WebKit on macOS and Linux).
