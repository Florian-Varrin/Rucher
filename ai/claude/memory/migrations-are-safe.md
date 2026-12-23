---
name: migrations-are-safe
description: Never advise backing up carnet.db before a release; a migration must not break
metadata:
  type: feedback
---

Do not suggest a backup of `carnet.db`, or warn about its migrations, when announcing a release or an update.

**Why:** a migration is expected never to break an existing database. A backup reminder at each release is noise, and shifts onto the user what the tests must guarantee.

**How to apply:** prove a new migration with a `schema-v<N>.test.ts` that upgrades a database holding rows, before it is committed. If one is untested or broken, fix that instead of warning about it.
