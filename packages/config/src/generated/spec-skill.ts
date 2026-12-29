// Generated from docs/spec-skill/SKILL.md by pnpm run build. Do not edit.
export const SPEC_SKILL = `---
name: rucher-spec
description: "Write or update a Rucher spec: markdown files plus the rucher-index.yaml listing them. Use when asked to write, split, index or update a spec."
---

# Write a Rucher spec

A spec is a folder of files. An index next to them, \`rucher-index.yaml\`, lists what each one holds, so that an agent opens one file or one section instead of all of them. This skill writes both together. Index format: **version 1**.

## The files

- Markdown, one subject per file, in any layout. Nothing is imposed on their content: no header, tag or numbering.
- Give each file headings that say what is under them: a section is read by the start of its heading.
- Keep what exists. When asked only to index a spec, write the index and change no other file.

Conventions that help, none required by the format:

- a short status file, listed first, saying where the work stands;
- a changelog file, and a new \`revision\` in the index on every change.

## The index

\`rucher-index.yaml\` sits at the root of the spec folder.

\`\`\`yaml
version: 1
revision: 3
ignore:
  - mockups
  - "**/*.png"
entries:
  - path: status.md
    description: "Where the work stands: read this first"
    type: status
  - path: overview.md
    description: "The shop's framing: concepts, architecture"
    type: global
    sections:
      - { title: "1. Concepts", description: "Cart, order, payment" }
      - { title: "2. Architecture", description: "Services and what each one owns" }
  - path: features/checkout.md
    id: checkout
    description: "Checkout in the web shop: steps, errors, payment retries"
    type: feature
    status: ready
    depends: [overview]
\`\`\`

| Key        | Required | Value                                                         |
| ---------- | -------- | ------------------------------------------------------------- |
| \`version\`  | yes      | \`1\`, without quotes                                           |
| \`revision\` | no       | your revision of the whole spec, such as \`45\` or \`2026-01-31\` |
| \`ignore\`   | no       | files and folders left out of the index on purpose            |
| \`entries\`  | yes      | the list of files, in the order they are to be shown          |

Every file of the folder that no entry lists is reported, whatever its type, except the index, dotfiles and \`node_modules\`. Name in \`ignore\` what is not worth an entry (images, exports, sources of diagrams), as paths relative to the spec folder, in which \`*\` stands within one name and \`**\` across folders: \`*.png\` at the root only, \`**/*.png\` at any depth, \`images/**\` all that \`images\` holds. A folder covers all it holds. No \`!\`, no braces. Quote a pattern that starts with \`*\`: unquoted, YAML reads an alias and the index is refused.

Each entry:

| Key           | Required | Value                                                                                   |
| ------------- | -------- | --------------------------------------------------------------------------------------- |
| \`path\`        | yes      | the file, relative to the spec folder, with \`/\` and without \`.\` or \`..\`                 |
| \`description\` | yes      | one line, always quoted                                                                 |
| \`type\`        | yes      | free text: \`global\`, \`feature\`, \`decision\`…                                             |
| \`id\`          | no       | stable name, unique, without \`#\`; left out, it is the path without its extension        |
| \`status\`      | no       | \`draft\`, \`ready\`, \`done\` or \`obsolete\`: how mature the spec is, not how far the code is |
| \`depends\`     | no       | ids to read first, without a cycle                                                      |
| \`sections\`    | no       | a list of \`title\` and \`description\`, each description quoted                            |

A section \`title\` is the start of a heading as written in the file, without the \`#\` marks: \`"9.2"\` when headings are numbered, \`"Cart or order"\` otherwise. Only headings outside code blocks, lists and quotes count.

## Descriptions

Write them in double quotes, where an apostrophe needs nothing (\`"The shop's cart"\`) and a \`"\` is written \`\\"\`. In single quotes, a \`'\` is written \`''\` (\`'The shop''s cart'\`) and \`\\\` stands for itself. The same holds for every quoted value.

A reader decides from the description alone whether to open the file or section. Say what is in it, with the words someone would look for, not that it is a document about something. Update it when the content changes.

## What gets an index refused

The index is taken whole or not at all:

- a version other than \`1\`, or none;
- invalid YAML, a key written twice, several documents, a \`%YAML\` directive, anchors, aliases, tags;
- a key not listed above, at any level;
- an unquoted description;
- a \`title\`, \`id\` or \`path\` left unquoted and followed by \`#\` on its line;
- a number, \`true\`, \`false\`, \`null\` or nothing where text is expected (quote \`"9.2"\`; \`revision\` may be a number);
- an empty text, one on several lines, or one starting or ending with a space;
- a path, an id, a section title of one entry, a dependency or an ignored path listed twice;
- a dependency no entry has, or a cycle.

## Before handing over

1. Every \`path\` is a file of the folder, every file worth reading is listed, and \`ignore\` names the others.
2. Every section \`title\` is the start of a heading of its file.
3. Every description is quoted, and escaped as its quotes require.
4. \`revision\` changed if the spec did.

Where Rucher is installed, \`rucher spec index <folder>\` checks all of this and gives the line of each problem.
`;
