function pattern(path: string): RegExp {
  const segments = path.split('/');
  const source = segments.map((segment, at) => {
    const last = at === segments.length - 1;
    if (segment === '**') return last ? '.+' : '(?:[^/]+/)*';
    const name = segment.split(/\*+/).map((text) => text.replace(/[$()+.?[\\\]^{|}]/g, '\\$&'));
    return `${name.join('[^/]*')}${last ? '' : '/'}`;
  });
  return new RegExp(`^${source.join('')}$`);
}

/**
 * What an index leaves out on purpose: `*` stands within one name, `**` across folders. A folder
 * named, or whose whole content is, covers all it holds.
 */
export function specIgnore(paths: readonly string[]): (path: string, folder: boolean) => boolean {
  const files = paths.map(pattern);
  const folders = paths.flatMap((path) =>
    path.endsWith('/**') ? [pattern(path), pattern(path.slice(0, -3))] : [pattern(path)],
  );
  return (path, folder) => (folder ? folders : files).some((one) => one.test(path));
}
