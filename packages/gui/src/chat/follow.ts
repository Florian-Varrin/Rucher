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
  return {
    reset(): void {
      stick = true;
    },
    scrolled(metrics: Metrics): void {
      stick = nearBottom(metrics);
    },
    follows(): boolean {
      return stick;
    },
  };
}
