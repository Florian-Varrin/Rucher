export interface HistoryQuery {
  limit: number;
  // The most entries an `after` page returns; the limit when absent.
  afterMax?: number;
  before?: string;
  after?: string;
}

export interface PageOf<T> {
  messages: T[];
  start: number;
  total: number;
  restarted?: true;
}

export function pageOf<T extends { id: string }>(entries: T[], query: HistoryQuery): PageOf<T> {
  const total = entries.length;
  const newest = (restarted?: true): PageOf<T> => {
    const start = Math.max(0, total - query.limit);
    return { messages: entries.slice(start), start, total, ...(restarted ? { restarted } : {}) };
  };
  const cursor = query.before ?? query.after;
  if (cursor === undefined) return newest();
  const index = entries.findIndex((entry) => entry.id === cursor);
  if (index < 0) return newest(true);
  if (query.before !== undefined) {
    const start = Math.max(0, index - query.limit);
    return { messages: entries.slice(start, index), start, total };
  }
  return {
    messages: entries.slice(index + 1, index + 1 + (query.afterMax ?? query.limit)),
    start: index + 1,
    total,
  };
}
