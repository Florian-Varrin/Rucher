// A browser hands a dropped file without its path; a file manager or an editor may add file URLs.

export interface Dropped {
  paths: string[];
  // Files the drop gave without a path.
  unnamed: number;
}

export function pathsFromUriList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .flatMap((line) => {
      let url: URL;
      try {
        url = new URL(line);
      } catch {
        return [];
      }
      if (url.protocol !== 'file:' || (url.host && url.host !== 'localhost')) return [];
      const path = decodeURIComponent(url.pathname);
      return [/^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path];
    });
}

export function droppedPaths(data: Pick<DataTransfer, 'getData' | 'files'>): Dropped {
  const paths = pathsFromUriList(data.getData('text/uri-list'));
  return { paths, unnamed: paths.length > 0 ? 0 : data.files.length };
}

export function carriesFiles(data: Pick<DataTransfer, 'types'> | null): boolean {
  return !!data && (data.types.includes('Files') || data.types.includes('text/uri-list'));
}
