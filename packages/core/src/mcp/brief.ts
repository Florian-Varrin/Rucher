import type { Brief, BriefPart } from '../brief.ts';
import { ENVIRONMENT_RULE, formatBytes, loopRule, notesRule, RESOURCES_RULE } from '@rucher/render';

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

export function renderBrief(brief: Brief, resources?: string): string {
  const lines = [`# Brief of ${brief.name} (${brief.kind})`, ''];
  lines.push('## Mission', '', brief.mission ?? brief.task ?? 'none given', '');
  if (brief.contract) {
    const replaces = brief.replacesDefinition
      ? ['It replaces the one in your agent definition.', '']
      : [];
    lines.push('## Contract', '', ...replaces, brief.contract, '');
  }
  lines.push('## Environment', '', ENVIRONMENT_RULE, '', RESOURCES_RULE, '');
  if (brief.notesPath) lines.push('## Notes', '', notesRule(brief.notesPath), '');
  if (brief.loop) lines.push('## Loop', '', loopRule(brief.loop.target), '');
  if (resources) lines.push('## Resources', '', resources, '');
  const references = brief.parts.filter((part) => part.type === 'reference');
  if (references.length) {
    lines.push('## Documents to read', '', ...references.flatMap(partLines), '');
  }
  for (const part of brief.parts.filter((item) => item.type !== 'reference')) {
    lines.push(...partLines(part));
  }
  return lines.join('\n').trimEnd();
}
