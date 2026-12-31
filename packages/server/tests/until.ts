import { PATIENCE_MS } from '../../system/tests/patience.ts';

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
