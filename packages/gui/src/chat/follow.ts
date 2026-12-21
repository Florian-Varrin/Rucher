const THRESHOLD = 40;

export interface Metrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

// Whether a thread follows its bottom: true until the reader scrolls up.
export function createFollow() {
  let stick = true;
  return {
    reset(): void {
      stick = true;
    },
    scrolled(metrics: Metrics): void {
      stick = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < THRESHOLD;
    },
    follows(): boolean {
      return stick;
    },
  };
}
