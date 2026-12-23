---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Breaking change. A session summary and a session view carry a computed `activity` (`running`, `waiting` or `idle`), an `age` (`recent`, `past`, `dormant` or `archived`) and `archivedAt` instead of `status`. Sessions archive by age: a sweep at session start, at server start and on `session.create` and `session.resume` stamps the idle ones that reached the archive age (live sessions wait for their process to end), and the new `sessions.age` config sets the thresholds. `session.archive` and `find` are final methods; `session.archive` refuses a session that is not idle (`SESSION_NOT_IDLE`) and `session.resume` an archived one (`SESSION_ARCHIVED`). `rucher sessions drop` becomes `rucher sessions archive` and the MCP tool `session_drop` becomes `session_archive`, with no alias; `rucher sessions clean --older-than` is removed, `clean` archives by age. A named session is now deleted after 3 idle days only when you archived it by hand and it has no agent history: one archived by age, by the sweep or by `clean`, is kept. `--purge` also deletes the conversations of the agents the server ran for the session, except those of read-only agents closed before it was archived. `rucher sessions` lists temp sessions and hides dormant ones, `session.list` always includes temp sessions, and `rucher find` leaves archived sessions out. The GUI sidebar shows recent sessions, a folded Past group and a dormant counter, with a dormant search and an archive action.
