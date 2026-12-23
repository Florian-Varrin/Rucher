---
'@rucher/cli': minor
'@rucher/gui': minor
---

The desktop app ships as a `.deb` (amd64) named `rucher-desktop`, attached to its own `gui-v<version>` GitHub Release, a prerelease for a beta. It needs the `rucher` CLI installed, and finds it even when only the login shell's PATH holds it (nvm, fnm, pnpm); `rucher new` and `rucher resume` open it with `--interface rucher`. It runs as a single instance, opens what an agent waits on when you click its notification (Linux), takes files dropped on it or picked from disk, and pastes images (on Linux with `wl-clipboard` or `xclip`). Closing its window quits it; the server and your sessions keep running.
