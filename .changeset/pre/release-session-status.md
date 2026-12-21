---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Breaking change. A session summary and a session view carry a computed `activity` (`running`, `waiting` or `idle`), an `age` (`recent`, `past`, `dormant` or `archived`) and `archivedAt` instead of `status`. Sessions archive by age: a sweep at session start, at server start and on `session.create` and `session.resume` stamps the idle ones that reached the archive age (live sessions wait for their process to end), and the new `sessions.age` config sets the thresholds. `session.archive` and `find` are final methods; `session.archive` refuses a session that is not idle (`SESSION_NOT_IDLE`) and `session.resume` an archived one (`SESSION_ARCHIVED`). `rucher sessions drop` becomes `rucher sessions archive` and the MCP tool `session_drop` becomes `session_archive`, with no alias; `rucher sessions clean --older-than` is removed, `clean` archives by age. `rucher sessions` lists temp sessions and hides dormant ones, `session.list` always includes temp sessions, and `rucher find` leaves archived sessions out. The GUI sidebar shows recent sessions, a folded Past group and a dormant counter, with a dormant search and an archive action. Schema v34 adds `archived_at` and drops `sessions.summary`: this migration is one-way, and an earlier rucher refuses a Carnet at v34, so keep every `rucher` of the machine on this beta once it opened the database.
