# Spec index

A spec is a folder of files in any format. An index next to them, `rucher-index.yaml`, lists what each one holds, so that a reader can open one file or one section instead of all of them. Rucher reads the index and never writes into a spec file.

Only the format exists for now: no command, session or agent reads an index yet.

```yaml
# specs/rucher-index.yaml
version: 1
revision: 45
entries:
  - path: overview.md
    id: overview
    description: 'Framing of the shop, concepts, architecture'
    type: global
    sections:
      - { title: '9.2', description: 'Cart or order' }
  - path: features/checkout.md
    description: 'Checkout in the web shop'
    type: feature
    status: ready
    depends: [overview]
```

| Key        | Required | Value                                                                                 |
| ---------- | -------- | ------------------------------------------------------------------------------------- |
| `version`  | yes      | `1`, without quotes                                                                   |
| `revision` | no       | the author's revision of the whole spec, kept as written (`45`, `2026-12-20`, `1.10`) |
| `entries`  | yes      | the list of files, in the order they are to be shown                                  |

Each entry:

| Key           | Required | Value                                                                                                                  |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `path`        | yes      | the file, relative to the spec folder, with `/` and without `.` or `..`                                                |
| `description` | yes      | one line, always quoted: what tells a reader whether to open the file                                                  |
| `type`        | yes      | free text (`global`, `feature`, `decision`…)                                                                           |
| `id`          | no       | stable name, unique in the index and without `#`; left out, it is the path without its extension (`features/checkout`) |
| `status`      | no       | `draft`, `ready`, `done` or `obsolete`: how mature the spec is, not how far the code is                                |
| `depends`     | no       | ids to read first, without a cycle                                                                                     |
| `sections`    | no       | a list of `title` and `description` (quoted)                                                                           |

A section is named by the start of its heading as written in the file: `'9.2'` when headings are numbered, `"Cart or order"` otherwise. Quote a title that YAML would read as a number, `true` or `null`, or that holds ` #`, which starts a comment.

## What is refused

An index is taken whole or not at all, and each problem is reported with its line and entry:

- a version other than `1`, or none;
- invalid YAML, duplicate keys, several documents, a `%YAML` directive, anchors, aliases, tags;
- an unknown key, at any level;
- an unquoted description;
- an unquoted section title, id or path followed by a `#` on its line (`'9.2' # note` is fine);
- a number, `true`, `false`, `null` or nothing where text is expected (the revision may be a number);
- an empty text, one that spans lines, or one that starts or ends with a space;
- a path, an id, a section title of one entry, or a dependency listed twice;
- a dependency no entry has, or a cycle.

Whether the files and headings exist is not part of this check.
