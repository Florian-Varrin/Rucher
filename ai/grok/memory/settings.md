---
name: settings
description: GUI Settings window landmarks
metadata:
  type: reference
---

The Settings dialog is `packages/gui/src/settings/`. Interface rows are built in `interface.ts` from `vim.ts`, `layout.ts` and `times.ts`. Other rows come from `settings.list`. Ctrl+, is the `settings` command in `src/shell/commands.ts`. Open file is `Platform.openFile` (`open_rucher_file` in the shell). Tests: `packages/gui/tests/settings.test.ts`. `change` and `saveKey` return whether the write passed. After a control disappears, `Settings.vue` puts the focus back in the dialog. A records row is sent only when every cell is filled; a refused records write keeps the typed cells. A refused write (`store.ts` `refused`) clears the footer message and Undo, shows the reason at once, reloads, then sets the reason again only if the page and an epoch counter are unchanged. A successful `load` clears `state.error`. A refused text or triple field goes back to the saved value only if the draft still equals the value that was sent (`SettingRow.vue`).
