import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WORKFLOW_PATH } from './skill.ts';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const CORE_RULES_PATH = `${repositoryRoot}packages/config/src/generated/core-rules.ts`;

function extractSection(workflow: string, name: string): string {
  const match = new RegExp(
    `<!-- prompt:${name} start -->([\\s\\S]*?)<!-- prompt:${name} end -->`,
  ).exec(workflow);
  if (!match?.[1]) throw new Error(`docs/workflow.md has no prompt:${name} section`);
  return match[1].trim();
}

export function extractCoreRules(workflow: string): string {
  return extractSection(workflow, 'core');
}

export function extractServerRules(workflow: string): string {
  return extractSection(workflow, 'server');
}

export function extractServerAgentRules(workflow: string): string {
  return extractSection(workflow, 'server-agent');
}

// What only the code domain knows, joined after the generic rules of the same section.
export function extractCodeRules(workflow: string): {
  core: string;
  server: string;
  serverAgent: string;
} {
  return {
    core: extractSection(workflow, 'core-code'),
    server: extractSection(workflow, 'server-code'),
    serverAgent: extractSection(workflow, 'server-agent-code'),
  };
}

export function templateLiteral(text: string): string {
  return `\`${text.replace(/[`\\]/g, '\\$&').replace(/\$\{/g, '\\${')}\``;
}

export function renderCoreRules(workflow: string): string {
  return [
    '// Generated from docs/workflow.md by pnpm run build. Do not edit.',
    `export const CORE_RULES = ${templateLiteral(extractCoreRules(workflow))};`,
    '',
    `export const SERVER_RULES = ${templateLiteral(extractServerRules(workflow))};`,
    '',
    `export const SERVER_AGENT_RULES = ${templateLiteral(extractServerAgentRules(workflow))};`,
    '',
    'export const CODE_RULES = {',
    ...Object.entries(extractCodeRules(workflow)).map(
      ([section, text]) => `  ${section}: ${templateLiteral(text)},`,
    ),
    '};',
    '',
  ].join('\n');
}

export function writeCoreRules(): void {
  writeFileSync(CORE_RULES_PATH, renderCoreRules(readFileSync(WORKFLOW_PATH, 'utf8')));
}
