import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// Every temporary folder of the run, its child processes' included, lands under one root removed
// after the last test file: a server stopped by a test still logs its sockets' close a moment later.
const VARIABLES = ['TMPDIR', 'TMP', 'TEMP', 'CARNET_TEST_ROOT'] as const;

export default function setup(): () => void {
  const saved = VARIABLES.map((name) => process.env[name]);
  // Short: the servers' Unix socket paths under it must stay within 104 bytes on macOS.
  const root = mkdtempSync(join(tmpdir(), 'rt-'));
  for (const name of VARIABLES) process.env[name] = root;
  // The only place a test may open a Carnet database in, linked or not.
  process.env.CARNET_TEST_ROOT = [root, realpathSync(root)].join(delimiter);
  return () => {
    VARIABLES.forEach((name, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
}
