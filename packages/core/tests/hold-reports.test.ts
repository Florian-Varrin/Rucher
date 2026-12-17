import { CORE_RULES } from '@rucher/config';
import { expect, test } from 'vite-plus/test';

test('the core rules hold fork reports until the human asks', () => {
  expect(CORE_RULES).toContain('"<name> finished, report ready"');
  expect(CORE_RULES).toMatch(/until the human asks|only when the human asks/);
  expect(CORE_RULES).toContain('carries no results');
});
