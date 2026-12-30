import { randomUUID } from 'node:crypto';

// Claude Code drops a uuid it has seen, taken back or not, and still replays it as read. Each new
// attempt goes under another version digit and a variant no standard uuid bears, which leads back
// to the id. Only a v4 id does: any other reads under a random uuid once sent again.
const VERSIONS = '89abcdef';
// The two high bits of the variant digit; a v4 one has `10`, the two low bits are the id's.
const VARIANTS = [0, 4, 12];
const PARTS =
  /^([0-9a-f]{8}-[0-9a-f]{4}-)([0-9a-f])([0-9a-f]{3}-)([0-9a-f])([0-9a-f]{3}-[0-9a-f]{12})$/i;

export function wireUuid(id: string, attempt: number): string {
  if (attempt === 0) return id;
  const [, head, version, middle, variant, tail] = PARTS.exec(id) ?? [];
  const bits = parseInt(variant ?? '', 16);
  const high = VARIANTS[Math.floor((attempt - 1) / VERSIONS.length)];
  if (version !== '4' || bits >> 2 !== 2 || high === undefined) return randomUUID();
  const mark = VERSIONS[(attempt - 1) % VERSIONS.length]!;
  return `${head}${mark}${middle}${(high | (bits & 3)).toString(16)}${tail}`;
}

export function messageIdOf(uuid: string): string {
  const [, head, version, middle, variant, tail] = PARTS.exec(uuid) ?? [];
  if (!version || !VERSIONS.includes(version.toLowerCase())) return uuid;
  const bits = parseInt(variant!, 16);
  if (bits >> 2 === 2) return uuid;
  return `${head}4${middle}${(8 | (bits & 3)).toString(16)}${tail}`;
}
