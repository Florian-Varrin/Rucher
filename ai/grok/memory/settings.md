---
name: settings
description: GUI Settings window landmarks
metadata:
  type: reference
---

The Settings dialog is `packages/gui/src/settings/`. Interface rows are built in `interface.ts` from `vim.ts`, `layout.ts` and `times.ts`. Other rows come from `settings.list`. Ctrl+, is the `settings` command in `src/shell/commands.ts`. Open file is `Platform.openFile` (`open_rucher_file` in the shell). Tests: `packages/gui/tests/settings.test.ts`. `change` and `saveKey` return whether the write passed. After a control disappears, `Settings.vue` puts the focus back in the dialog. A records row is sent only when every cell is filled; a refused text write keeps the typed rows.
