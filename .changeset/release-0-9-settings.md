---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Change Rucher's settings in the app: `Ctrl+,` opens Settings, with a Global page and one per workspace. Each setting says what it does and where its value comes from. A change is saved at once in the same config files, with Undo and a way back to the inherited value, and a file changed by hand is read again without a restart.
