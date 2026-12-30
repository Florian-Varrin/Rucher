import type { Brief, BriefPart } from '../brief.ts';
import {
  ENVIRONMENT_RULE,
  formatBytes,
  loopRule,
  notesRule,
  PLAN_SPEC_RULE,
  reportLines,
  RESOURCES_RULE,
  writeRule,
} from '@rucher/render';

// Longer than any run of backticks inside, so the document cannot close it.
function fenced(text: string): string[] {
  const runs = [...text.matchAll(/`+/g)].map((run) => run[0].length);
  const fence = '`'.repeat(Math.max(2, ...runs) + 1);
  return [fence, text, fence];
}

function specLines(part: BriefPart, agent: string): string[] {
  const { title, text, problem, specRef, heading, missing } = part;
  if (problem) return [`- ${title}${missing ? ' (missing)' : ''}: ${problem}`];
  const section = heading === undefined ? '' : ` · section "${heading}"`;
  const size = `${formatBytes(part.bytes ?? null)}${section}`;
  if (text !== undefined) return [`- ${title} · ${size}, pasted here`, ...fenced(text)];
  return [
    `- ${title} · ${size}: read it with \`spec_read\` (ref \`${specRef}\`, agent \`${agent}\`)`,
  ];
}

function referenceLines(part: BriefPart, agent: string): string[] {
  if (part.specRef) return specLines(part, agent);
  const missing = part.missing ? ' (missing)' : '';
  if (!part.path) return [`- ${part.title}${missing}`];
  const size = formatBytes(part.bytes ?? null);
  const pastEnd = part.pastEnd ? ' (the file has no such lines)' : '';
  const chosen = part.lines ? ` · lines ${part.lines}${pastEnd}` : '';
  const pasted = part.text === undefined ? '' : ', pasted here';
  const line = `- ${part.title}: ${part.path} · ${size}${chosen}${missing}${pasted}`;
  return [line, ...(part.text === undefined ? [] : fenced(part.text))];
}

function partLines(part: BriefPart, agent: string): string[] {
  const missing = part.missing ? ' (missing)' : '';
  if (part.type === 'reference') return referenceLines(part, agent);
  const lines = [`## ${part.title}${missing}`];
  if (part.path)
    lines.push(`file: ${part.path}${part.bytes != null ? ` · ${formatBytes(part.bytes)}` : ''}`);
  if (part.text) lines.push('', part.text);
  return [...lines, ''];
}

function goalLines(brief: Brief): string[] {
  const mission = brief.mission ?? brief.task ?? 'none given';
  if (!brief.missionOf) return [mission];
  const work = brief.parts.some((part) => part.type === 'findings')
    ? 'fix the findings listed below'
    : brief.fromPlan || brief.missionOf === 'plan'
      ? 'carry out your plan'
      : 'go on with the task under your new contract';
  if (brief.fromPlan) return [`Now, as ${brief.kind}: ${work}.`];
  return [
    `Now, as ${brief.kind}: ${work}.`,
    '',
    `### Former goal, as ${brief.missionOf}: already done`,
    '',
    mission,
    ...(brief.formerDone ? ['', `Done when, then: ${brief.formerDone}`] : []),
  ];
}

// What was asked, in the same form for every agent.
function askedLines(brief: Brief): string[] {
  const lines = ['## Goal', '', ...goalLines(brief), ''];
  if (brief.why) lines.push('## Why', '', brief.why, '');
  if (brief.done) lines.push('## Done when', '', brief.done, '');
  return lines;
}

export function renderBrief(brief: Brief, resources?: string): string {
  const lines = [`# Brief of ${brief.name} (${brief.kind})`, ''];
  lines.push(...askedLines(brief));
  if (brief.preset) {
    lines.push(`## Way of working (preset ${brief.preset.name})`, '', brief.preset.text, '');
  }
  if (brief.contract) {
    const replaced = brief.replacesEarlier
      ? 'the contract you started with'
      : brief.replacesDefinition && 'the one in your agent definition';
    const replaces = replaced ? [`It replaces ${replaced}.`, ''] : [];
    lines.push('## Contract', '', ...replaces, brief.contract, '');
  }
  lines.push('## Environment', '', ENVIRONMENT_RULE, '', RESOURCES_RULE, '');
  if (brief.report) lines.push('## Report', '', ...reportLines(brief.report), '');
  if (brief.writes) lines.push('## Where you may write', '', writeRule(brief.writes), '');
  if (brief.notesPath) lines.push('## Notes', '', notesRule(brief.notesPath), '');
  if (brief.loop) lines.push('## Loop', '', loopRule(brief.loop.target), '');
  if (resources) lines.push('## Resources', '', resources, '');
  if (brief.briefWriting) lines.push('## Writing a brief', '', brief.briefWriting, '');
  if (brief.levels) lines.push('## Levels', '', brief.levels, '');
  if (brief.specs) lines.push('## Specs', '', brief.specs, '');
  if (brief.specs && brief.briefWriting) lines.push(PLAN_SPEC_RULE, '');
  const references = brief.parts.filter((part) => part.type === 'reference');
  if (references.length) {
    lines.push(
      '## Documents to read',
      '',
      ...references.flatMap((part) => partLines(part, brief.name)),
      '',
    );
  }
  for (const part of brief.parts.filter((item) => item.type !== 'reference')) {
    lines.push(...partLines(part, brief.name));
  }
  return lines.join('\n').trimEnd();
}
