const THRESHOLD = 40;

export interface Metrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  clientWidth?: number;
}

export function nearBottom(metrics: Metrics): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < THRESHOLD;
}

// Whether a thread follows its bottom: true until the reader scrolls up.
export function createFollow() {
  let stick = true;
  let top = Infinity;
  let size = '';
  // Says whether the box was resized since the last position read.
  const read = (metrics: Metrics): boolean => {
    const next = `${metrics.clientWidth ?? 0}x${metrics.clientHeight}`;
    const resized = size !== '' && next !== size;
    size = next;
    top = metrics.scrollTop;
    return resized;
  };
  return {
    // The thread is about to be put where the reader left it, above its end.
    leave(): void {
      stick = false;
    },
    reset(): void {
      stick = true;
      top = Infinity;
      size = '';
    },
    scrolled(metrics: Metrics): void {
      const before = top;
      // Text that wraps anew moves the position on its own: only the reader's move up leaves.
      const resized = read(metrics);
      if (nearBottom(metrics)) stick = true;
      else if (!resized && metrics.scrollTop < before) stick = false;
    },
    // The thread moved itself: its scroll event comes later, maybe over more text.
    placed(metrics: Metrics): void {
      read(metrics);
    },
    // A line was opened or closed in place: following on would move it.
    toggled(metrics: Metrics): void {
      stick = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= 1;
      read(metrics);
    },
    follows(): boolean {
      return stick;
    },
  };
}
