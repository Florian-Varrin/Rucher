---
'@rucher/gui': minor
---

The desktop GUI ships as a `.deb` (amd64) named `rucher-desktop`, attached to its own `gui-v<version>` GitHub Release, a prerelease for a beta. It needs the `rucher` CLI installed; started from the desktop menu, it finds a `rucher` that only the login shell's PATH holds (nvm, fnm, pnpm) and runs it with that PATH.
