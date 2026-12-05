# AGENTS.md

Instructions for every AI agent working in this repository (Claude, Grok, Cursor, Codex…).
This file is committed and maintained by the team. Tool-specific config files (`CLAUDE.md`, `GROK.md` at the root) are **local and ignored by Git**: each developer puts their personal config there, and they must point to this file (for Claude: a line `@AGENTS.md`).

**Goal**: any conversation can be dropped at any time. A new thread must be able to rebuild the context by reading `ai/` and the code, without replaying the history.

## 1. The `ai/` folder

```
ai/
  common/      general project context, neutral, shared by every agent and human
  <agent>/     each agent's own space (claude/, grok/, …)
    reading.md   how this agent reads and understands common/
    memory/      what this agent has learned, one file per topic
```

How files are named and organised inside `common/` and `memory/` is up to the agents. Keep them easy to navigate for a new thread: clear file names, one file per topic, split a file when it grows long.

Your folder is `ai/<your-name>/`, lowercase: `claude`, `grok`, `cursor`, `codex`… If it does not exist, create it with `reading.md` and `memory/`.

## 2. Reading

At the start of a task, read in this order:

1. `ai/common/`: the general project context.
2. `ai/<your-name>/reading.md`: your own guide to understanding `common/`.
3. `ai/<your-name>/memory/`: the files related to your task.
4. If useful, other agents' memory (`ai/<other>/memory/`), **read-only**.

Then read the code related to the task.

### Precedence when sources disagree

1. The repository **code**, for facts about what the system does
2. `ai/common/`
3. Your own folder `ai/<your-name>/`
4. Other agents' folders

If two sources disagree, follow the higher one, fix the wrong source if it is yours or in `common/`, and report the discrepancy in your answer.

Exception: when the code contradicts a recorded decision, the code may be the bug. Fix neither the decision nor the code on your own: report the discrepancy and let a human decide. Unless your task is to change that decision: then update the decision in the same commit as the code.

## 3. Where to write

| Folder             | You                                              | Other agents            | Humans |
| ------------------ | ------------------------------------------------ | ----------------------- | ------ |
| `ai/common/`       | ✅ general context only                          | ✅ general context only | ✅     |
| `ai/<your-name>/`  | ✅                                               | ❌                      | ✅     |
| `ai/<other>/`      | ❌                                               | —                       | ✅     |
| Local, outside Git | ✅ anything specific to a machine or a developer | ✅                      | ✅     |

**The sorting rule**: is it true and useful **whichever agent reads it**?

- **Yes** → `ai/common/`: a fact about the project, a decision, a pitfall, a convention. Written neutrally, without wording specific to your model.
- **No** → `ai/<your-name>/`: your way of understanding or approaching the project, your landmarks, your rephrasings, what helps you.

Common case: a remark from a human ("don't put comments in the template") is almost always a **project rule** → `common/`, not your own folder. Only a developer's personal preference stays local.

Project knowledge never goes into a user-level folder (`~/.claude`, the tool's global config…): it must travel with the code. Conversely, anything personal never goes into the repository (`CLAUDE.md`, `GROK.md` at the root, ignored by Git).

Never modify another agent's folder, even to fix a mistake: if the mistake is about general context, fix it in `common/`; otherwise, note the discrepancy in your own folder.

## 4. What to write

### `common/`

The general context, as it is **today**: what the system does, how it is built, the decisions and their reason (including what we chose not to do), known pitfalls, conventions, open points. Before adding, check the fact is not already there; if it is but is wrong or incomplete, fix it in place.

**A code change that makes `common/` wrong or incomplete updates `common/` in the same commit.** A change without its update is incomplete.

`common/` holds what is not written elsewhere: reasons, pitfalls, business rules, the overall picture. What the README, `docs/` or the code already document is **referenced, not copied** (file path and section).

A decision records the choice and its reason, not the history of steps. A resolved open point is **deleted**; its reason is kept as a decision if still useful.

### `reading.md`

How **you** read and interpret `common/`: terms to remember, sections that matter for your work, wording that helps you. Your model-specific adaptations go here, not in `common/`.

### `memory/`

What you learn while working and what is useful to you: your summary of a module, your landmarks, your ways of doing things in this repository.

You may rephrase what the code or `common/` say in your own words, but **cite the source** (file path or `common/` file) instead of copying values. If the source changes, your memory stays right or the discrepancy shows.

### What does not belong in `ai/`

- **History and changelog**: Git, commits and PRs handle that.
- **Initial prompt or original spec**: `ai/` describes the present state; an outdated design document misleads agents.
- **What is finished**: "Done" sections, resolved points, completed tasks.

## 5. How to write

- **In English**, like the code.
- **Edit in place**: describe the present state. A fact that became wrong is fixed or **deleted**, not contradicted further down. No growing log.
- **Source**: give one for facts the code does not show and that can go stale (AWS or external API checks, decisions, pitfalls), with the date you checked it.
- **Factual and short**: write so that another agent or a human understands you, without emphatic wording.
- **If you are not sure**, say so ("not verified", "inferred from …").
- **Diagrams**: as text sources (SVG, Mermaid, draw.io). No image alone, which can be neither read nor edited.

## 6. Forbidden

- **No secrets**: tokens, passwords, keys, URLs with credentials, `.env` content. Write at most "secret in `<file>`", never the value.
- **No customer data**: content, exports, personal data.
- **Nothing specific to a machine**: session logs, session ids, sub-agent state, local paths, drafts. These stay local, outside the repository (folder ignored by Git).
- Nothing model-specific in `ai/common/`, no change to another agent's folder (see § 3).

## 7. Commits

- Whoever commits the work commits the related `ai/` changes with it, **without mandatory review**.
- On a Git conflict in `ai/`, merge both sides; keep the most recent version only where they contradict each other. When in doubt, a human's edit wins over an agent's.
