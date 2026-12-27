import { expect, test } from 'vite-plus/test';
import { writeRule } from '../src/agents/texts.ts';

test('the report and notes are to be written with the file tools', () => {
  expect(writeRule({ report: '/w/reports/look-1.md' })).toContain('never the shell');
});
