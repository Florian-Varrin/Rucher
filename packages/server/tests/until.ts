// Long enough for a loaded computer: a test that passes never waits for it.
const PATIENCE_MS = 15_000;

export async function until(
  check: () => Promise<boolean> | boolean,
  what = 'a condition',
): Promise<void> {
  const end = Date.now() + PATIENCE_MS;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
