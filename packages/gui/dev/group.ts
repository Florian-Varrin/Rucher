import type { ChildProcess } from 'node:child_process';

// Stops a child spawned `detached` with its own children: `vp dev` leaves its Vite running.
export function stopGroup(child: ChildProcess): void {
  try {
    process.kill(-child.pid!, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}
