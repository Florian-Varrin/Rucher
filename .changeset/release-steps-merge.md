---
'@rucher/protocol': minor
'@rucher/cli': minor
---

Breaking change. A workflow that masks another under the same name, or names it in `extends`, merges its `steps` by index: each step merges over the inherited step at the same index, and a step past the inherited list is appended. A step's `run` and `loop` are replaced whole, and a step that names another kind replaces the inherited step. Before, the child's `steps` replaced the inherited list whole.
