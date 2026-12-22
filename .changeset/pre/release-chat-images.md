---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

`chat.send` takes `images` (PNG, JPEG, GIF or WebP, at most 5, 5 MB each and 10 MB in all) for the main and the agents, when the harness takes images (`RunnerInfo.images`); the text may be empty when images are sent. The history shows `[image]` where a message had one. The GUI pastes images into the message as thumbnails, checks the same limits before sending, keeps them when a send fails, and says so when the target takes none.
