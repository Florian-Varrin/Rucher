import type { Platform } from './platform.ts';
import { webPlatform } from './web.ts';

export type { Platform } from './platform.ts';

export function currentPlatform(): Platform {
  const query = new URLSearchParams(location.search);
  return webPlatform({
    url: import.meta.env.VITE_RUCHER_WS,
    mock: query.has('mock'),
  });
}
