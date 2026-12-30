function parts(version: string): number[] {
  return version.split('.').map((part) => Number.parseInt(part, 10) || 0);
}

export function compareVersions(a: string, b: string): number {
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return Math.sign(delta);
  }
  return 0;
}

export interface CheckedBinary {
  name: string;
  path: string;
  version: string | null;
  minimum: string | null;
  // The first version past the supported range.
  below?: string | undefined;
  // Why that minimum.
  why?: string | undefined;
  fix?: string | undefined;
}

/** Why a binary may not fit its adapter; null when it does. */
export function versionWarning(binary: CheckedBinary): string | null {
  const { name, path, version, minimum, below, why, fix } = binary;
  const old = minimum !== null && (!version || compareVersions(version, minimum) < 0);
  const recent = !!below && !!version && compareVersions(version, below) >= 0;
  if (!old && !recent) return null;
  const found = version ? `${name} ${version}` : `${name} of unknown version`;
  const wrong = old
    ? `is older than ${minimum}${why ? `, ${why}` : ''}`
    : `is not supported: it must be older than ${below}`;
  return `${found} at ${path} ${wrong}${fix ? `: ${fix}` : ''}`;
}
