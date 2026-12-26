import { reactive } from 'vue';

export const TIMES_KEY = 'rucher.gui.times';
export const TICK_MS = 10_000;

const MINUTE = 60_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const two = (value: number): string => String(value).padStart(2, '0');
const hour = (date: Date): string => `${two(date.getHours())}:${two(date.getMinutes())}`;
const day = (date: Date): string => `${date.getDate()} ${MONTHS[date.getMonth()]}`;

// A time ahead of the clock reads as now.
export function age(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h${minutes % 60 ? ` ${two(minutes % 60)}` : ''} ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export const isOld = (at: number, now: number): boolean => now - at >= MINUTE;

export function stamp(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  const year = date.getFullYear() === today.getFullYear() ? '' : ` ${date.getFullYear()}`;
  const dated = date.toDateString() === today.toDateString() ? '' : `${day(date)}${year} `;
  return `${dated}${hour(date)} · ${age(at, now)}`;
}

// Never changes: a thread is a live log, which would read every change out.
export function spoken(at: number): string {
  const date = new Date(at);
  return `${day(date)} ${date.getFullYear()}, ${hour(date)}`;
}

export interface Times {
  now: number;
  // Every item shows its time.
  shown: boolean;
  toggle(): void;
  // Keeps `now` moving while the page is visible, until released.
  watch(): () => void;
}

export function createTimes(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  page: () => Document | undefined = () => globalThis.document,
): Times {
  let watchers = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = (): void => {
    store.now = Date.now();
  };
  const run = (): void => {
    clearInterval(timer);
    timer = undefined;
    if (watchers === 0 || page()?.visibilityState === 'hidden') return;
    tick();
    timer = setInterval(tick, TICK_MS);
  };
  const store = reactive<Times>({
    now: Date.now(),
    shown: storage?.getItem(TIMES_KEY) === 'on',
    toggle() {
      store.shown = !store.shown;
      storage?.setItem(TIMES_KEY, store.shown ? 'on' : 'off');
    },
    watch() {
      if (++watchers === 1) {
        page()?.addEventListener('visibilitychange', run);
        run();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--watchers > 0) return;
        page()?.removeEventListener('visibilitychange', run);
        run();
      };
    },
  });
  return store;
}

export const times = createTimes(globalThis.localStorage);
