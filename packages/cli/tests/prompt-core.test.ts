import { readFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import {
  CORE_RULES_PATH,
  extractCodeRules,
  extractCoreRules,
  extractServerAgentRules,
  extractServerRules,
  renderCoreRules,
} from '../scripts/prompt-core.ts';
import { WORKFLOW_PATH } from '../scripts/skill.ts';

test('the core rules are generated from docs/workflow.md', () => {
  expect(readFileSync(CORE_RULES_PATH, 'utf8')).toBe(
    renderCoreRules(readFileSync(WORKFLOW_PATH, 'utf8')),
  );
});

test('the core rules section is extracted and escaped for a template literal', () => {
  const workflow =
    'intro\n<!-- prompt:core start -->\n- use `rucher` and ${x}\n<!-- prompt:core end -->\n' +
    '<!-- prompt:server start -->\n- in the app\n<!-- prompt:server end -->\n' +
    '<!-- prompt:server-agent start -->\n- report there\n<!-- prompt:server-agent end -->\n' +
    '<!-- prompt:core-code start -->\n- apply\n<!-- prompt:core-code end -->\n' +
    '<!-- prompt:server-code start -->\n- commit\n<!-- prompt:server-code end -->\n' +
    '<!-- prompt:server-agent-code start -->\n- no push\n<!-- prompt:server-agent-code end -->\nrest';
  expect(extractCoreRules(workflow)).toBe('- use `rucher` and ${x}');
  expect(renderCoreRules(workflow)).toContain('- use \\`rucher\\` and \\${x}');
  expect(extractServerRules(workflow)).toBe('- in the app');
  expect(extractServerAgentRules(workflow)).toBe('- report there');
  expect(extractCodeRules(workflow)).toEqual({
    core: '- apply',
    server: '- commit',
    serverAgent: '- no push',
  });
  expect(() => extractCoreRules('no markers')).toThrow(/prompt:core/);
  expect(() => extractServerRules('no markers')).toThrow(/prompt:server/);
  expect(() => extractCodeRules('no markers')).toThrow(/prompt:core-code/);
});

test('the core rules stay short and out of the skill', () => {
  const workflow = readFileSync(WORKFLOW_PATH, 'utf8');
  const code = extractCodeRules(workflow);
  expect(extractCoreRules(workflow).length + code.core.length).toBeLessThan(1500);
  expect(extractServerRules(workflow).length + code.server.length).toBeLessThan(1500);
  expect(extractServerAgentRules(workflow).length + code.serverAgent.length).toBeLessThan(1500);
  const skipped = workflow.slice(workflow.lastIndexOf('<!-- skill:skip start -->'));
  expect(skipped).toContain('<!-- prompt:core start -->');
});
