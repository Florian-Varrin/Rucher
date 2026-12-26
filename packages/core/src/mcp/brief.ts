import type { Brief, BriefPart } from '../brief.ts';
import {
  ENVIRONMENT_RULE,
  formatBytes,
  loopRule,
  notesRule,
  reportLines,
  RESOURCES_RULE,
  writeRule,
} from '@rucher/render';

function partLines(part: BriefPart): string[] {
  const missing = part.missing ? ' (missing)' : '';
  if (part.type === 'reference') {
    return [`- ${part.title}: ${part.path ?? '?'} · ${formatBytes(part.bytes ?? null)}${missing}`];
  }
  const lines = [`## ${part.title}${missing}`];
  if (part.path)
    lines.push(`file: ${part.path}${part.bytes != null ? ` · ${formatBytes(part.bytes)}` : ''}`);
  if (part.text) lines.push('', part.text);
  return [...lines, ''];
}

function missionLines(brief: Brief): string[] {
  const mission = brief.mission ?? brief.task ?? 'none given';
  if (!brief.missionOf) return [mission];
  const work = brief.parts.some((part) => part.type === 'findings')
    ? 'fix the findings listed below'
    : brief.missionOf === 'plan'
      ? 'carry out your plan'
      : 'go on with the task under your new contract';
  return [
    `Now, as ${brief.kind}: ${work}.`,
    '',
    `### Former mission, as ${brief.missionOf}: already done`,
    '',
    mission,
  ];
}

export function renderBrief(brief: Brief, resources?: string): string {
  const lines = [`# Brief of ${brief.name} (${brief.kind})`, ''];
  lines.push('## Mission', '', ...missionLines(brief), '');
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
  const references = brief.parts.filter((part) => part.type === 'reference');
  if (references.length) {
    lines.push('## Documents to read', '', ...references.flatMap(partLines), '');
  }
  for (const part of brief.parts.filter((item) => item.type !== 'reference')) {
    lines.push(...partLines(part));
  }
  return lines.join('\n').trimEnd();
}
