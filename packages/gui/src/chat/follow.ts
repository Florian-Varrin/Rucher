const THRESHOLD = 40;

export interface Metrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

export function nearBottom(metrics: Metrics): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < THRESHOLD;
}

// Whether a thread follows its bottom: true until the reader scrolls up.
export function createFollow() {
  let stick = true;
  let top = Infinity;
  return {
    reset(): void {
      stick = true;
      top = Infinity;
    },
    scrolled(metrics: Metrics): void {
      // Text that wraps anew moves the position down on its own: only a move up leaves the bottom.
      if (nearBottom(metrics)) stick = true;
      else if (metrics.scrollTop < top) stick = false;
      top = metrics.scrollTop;
    },
    // A line was opened or closed in place: following on would move it.
    toggled(metrics: Metrics): void {
      stick = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= 1;
      top = metrics.scrollTop;
    },
    follows(): boolean {
      return stick;
    },
  };
}
