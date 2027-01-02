import { isTauri } from '@tauri-apps/api/core';
import type { Platform } from './platform.ts';
import { tauriPlatform } from './tauri.ts';
import { webPlatform } from './web.ts';

export type {
  CliVersion,
  NativeImage,
  Notification,
  OpenTarget,
  Platform,
  Updater,
  UpdateOutput,
} from './platform.ts';

export function currentPlatform(): Platform {
  if (isTauri()) return tauriPlatform();
  const query = new URLSearchParams(location.search);
  return webPlatform({
    url: import.meta.env.VITE_RUCHER_WS,
    mock: query.has('mock'),
    second: query.get('second') ?? undefined,
    room: query.get('room') ?? undefined,
  });
}
