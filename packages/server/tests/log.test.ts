import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createLog } from '../src/log.ts';

test('the server log keeps one previous file', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rucher-server-')), 'state', 'server.log');
  const log = createLog(path, 40);
  log.write('first line of the log');
  log.write('second line of the log');
  log.write('third');
  expect(readFileSync(`${path}.1`, 'utf8')).toContain('second line');
  expect(readFileSync(path, 'utf8')).toContain('third');
});
