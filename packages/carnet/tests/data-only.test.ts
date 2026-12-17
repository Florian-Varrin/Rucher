import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';

const SOURCE = join(import.meta.dirname, '..', 'src');

test('Carnet holds data only: no file, process or machine access', () => {
  const offenders = readdirSync(SOURCE, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .filter((file) =>
      /from 'node:(?:fs|child_process|os)(?:\/[a-z]+)?'/.test(
        readFileSync(join(SOURCE, file), 'utf8'),
      ),
    );
  expect(offenders).toEqual([]);
});
