# @rucher/gui

Rucher's graphical client: a Vue app over the server protocol (`@rucher/protocol`). Private, not shipped yet. Today it holds the pupitre stub and the loop that lets coding agents run, drive and see the GUI in a browser.

## Platforms

Everything the host provides goes through `Platform` (`src/platform/platform.ts`): the connection to the server, starting it, notifications, opening a file in the editor, file dialogs. Only `web` exists: it connects over the dev WebSocket, or to the protocol mock with `?mock`, and its native gestures do nothing. The `tauri` implementation comes with the desktop shell.

## Dev loop

```bash
pnpm run dev:agent      # from the repo root, or pnpm --filter @rucher/gui dev:agent
```

It builds the packages the dev server needs, then starts on free ports, so each worktree has its own:

- the **dev server** (`dev/server.ts`): a real Rucher server on a temporary `RUCHER_HOME` and `CLAUDE_CONFIG_DIR`, removed at exit, seeded by `dev/seed.ts` (a Claude Code session whose agents wait on answer, apply, unblock, and one running; a server session whose main waits on a permission), with a scripted harness instead of a model (`dev/harness.ts`: it echoes, and asks a permission for a message starting with `ask `). A WebSocket on `127.0.0.1` relays each message to the server's socket and refuses any origin but loopback. The real server opens no port;
- **Vite**, on `127.0.0.1`.

It prints the URLs, then runs until stopped:

```
seeded: http://127.0.0.1:<port>/
mocked: http://127.0.0.1:<port>/?mock
server: ws://127.0.0.1:<port>
```

`?mock` serves `@rucher/protocol`'s fixtures from inside the page (`src/mock/server.ts`): no server, and resolving a permission is the one write it plays.

## Playwright MCP

The repo's `.mcp.json` (and `.cursor/mcp.json` for grok-build) declares one MCP server, `playwright`, run from this package's `@playwright/mcp` with `playwright-mcp.json`: Playwright's own Chromium (`channel: chromium`), an in-memory profile per run (`isolated`), requests limited to `127.0.0.1` and `localhost`. It never opens the user's Chrome, profile or extensions. `.claude/settings.json` enables it and allows the tools the loop needs: navigation, snapshot, click, typing and keys, hover, select, forms, waits, screenshots, console and network messages, tabs, close and resize. Running code in the page (`browser_evaluate`, `browser_run_code_unsafe`), uploads, drag and drop, dialogs and media emulation still ask.

Once per machine, install the browser:

```bash
pnpm --filter @rucher/gui browser:install
```

An agent then runs `pnpm run dev:agent` in the background, opens the printed URL with `browser_navigate`, reads the page with `browser_snapshot`, acts by reference (`browser_click`, `browser_type`), and takes `browser_take_screenshot`. The browser runs headless (`--headless`), so agents never open windows on the user's screen; drop the flag to watch one. Snapshots and screenshots land in `packages/gui/.playwright-mcp/` (git-ignored). With Claude Code, `ENABLE_TOOL_SEARCH` (`auto:5` or `true`) keeps the unused browser tools out of the context.

Elements carry `data-testid` and ARIA roles and labels, each button named after what it acts on: Playwright and the keyboard both rely on them. `pnpm run check` type-checks the `.vue` files with `vue-tsc`.

The browser does not test the native side (window, tray, notifications, spawning the server); that is for `tauri-driver` later, on Linux and Windows only. Chromium may render a little differently from the system WebView (WebKit on macOS and Linux).
