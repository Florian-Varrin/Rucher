// Claude Code mod: pins the session's rucher line under the prompt, beside the person's own
// statusLine. Carnet rewrites the line's file on every change, so a tick only stats it.

const TICK_MS = 2000;

/** @type {{ directory: string | undefined, shown: string | undefined, seen: string | undefined }} */
const state = { directory: undefined, shown: undefined, seen: undefined };

async function show($) {
  if (!state.directory) return;
  const path = `${state.directory}/${await $.session.id()}.txt`;
  let text;
  try {
    const { mtimeMs } = await $.fs.stat(path);
    if (`${path}:${mtimeMs}` === state.seen) return;
    state.seen = `${path}:${mtimeMs}`;
    text = (await $.fs.read(path)).trim();
  } catch {
    state.seen = undefined;
    text = '';
  }
  if (text === state.shown) return;
  state.shown = text;
  $.ui.status(text || undefined);
}

export const register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e);
    try {
      const { exitCode, stdout } = await $.process.run(['rucher', 'statusline', '--dir'], {
        timeoutMs: 5000,
      });
      if (exitCode === 0 && stdout.trim()) state.directory = stdout.trim();
    } catch {
      state.directory = undefined;
    }
    await show($);
    $.clock.every(TICK_MS, () => show($));
    return started;
  });

  on('turn.start', async ($, e, next) => {
    const result = await next(e);
    await show($);
    return result;
  });

  on('turn.complete', async ($, e, next) => {
    const result = await next(e);
    await show($);
    return result;
  });
};
