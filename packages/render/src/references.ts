import type { Reference } from '@rucher/carnet';

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'missing';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} kB`;
}

export function referenceLine(reference: Reference): string {
  const title = reference.title ? `${reference.title} · ` : '';
  const state = reference.removedAt ? ' (removed)' : reference.missing ? ' (missing)' : '';
  return `#${reference.id} ${title}${reference.path} · ${formatBytes(reference.bytes)}${state}`;
}
