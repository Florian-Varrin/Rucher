import { parseConfig } from '@rucher/config';
import { expect, test } from 'vite-plus/test';
import { definitions, resolvedConfig } from '../src/index.ts';
import { tempDirectory, testHome } from './helpers.ts';

const broken = () => ({
  definition: tempDirectory('definition-'),
  config: parseConfig({ interface: 'rucher' }, 'workspace.json'),
  configProblem: 'workspace.json: bad key',
});

test('a broken workspace config throws where it decides, and is shown as is where it is displayed', () => {
  const env = testHome();
  expect(() => resolvedConfig(env, broken())).toThrow(
    expect.objectContaining({ code: 'CONFIG_INVALID' }),
  );
  expect(resolvedConfig(env, broken(), { strict: false }).values.get('interface')).toBe('rucher');
});

test('definitions reads the built-in kinds and workflows', () => {
  const found = definitions(testHome());
  expect(found.kinds().resolved.has('implement')).toBe(true);
  expect(found.workflows().resolved.size).toBeGreaterThan(0);
});
