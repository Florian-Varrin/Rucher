# Spec index

A spec is a folder of files in any format. An index next to them, `rucher-index.yaml`, lists what each one holds, so that a reader can open one file or one section instead of all of them. Rucher reads the index and never writes into a spec file.

Spec folders can be declared and Rucher can read them, but no command or tool does it yet: only a workspace's `specs` can be set, and no session or agent is given them.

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

## Spec folders

A spec folder is attached at three levels, and they add up: an agent gets the workspace's folders, then its session's, then its own, each folder once. The workspace's are listed in [`workspace.json`](workspaces.md):

```json
{ "specs": ["~/code/shop-api/specs", { "path": "/data/shop-spec", "index": "index.yaml" }] }
```

A path is absolute or starts with `~`. The index is a file at the root of the folder, `rucher-index.yaml` unless `index` names another. A session's or agent's folders are kept in Rucher's database, and need a readable index to be attached.

## Reading

- `id` gives the whole file of an entry, `id#start of a title` one section of it, listed in the index or not.
- A section runs from the first heading whose text starts with the title to the next heading of the same or a higher level. Files are read as CommonMark: a `#` in a code block, an HTML comment or the frontmatter is no heading, and neither is a heading inside a list or a quote.
- An unknown entry or title is an error that lists the entries or headings there are.
- When several folders hold an id, the folder has to be named, with its index when it is attached with two.
- A file is read only when it really is in its folder: a link or `..` leading out is refused.

Rucher never writes in a spec folder.

## What changed

Each time it reads an index, Rucher keeps a hash of every entry and listed section, in its database. A folder can then be compared with an earlier revision, or with a date when the index has none: entries and sections added, removed or modified, and entries whose file changed but not their description.

- Only a revision Rucher has read can be compared with.
- A revision stands for what it held when Rucher first read it, so a file edited without a new number still shows as changed since it.
- Each session and agent also keeps what it read, and can ask which of those pieces have changed or are gone. Those of a folder that cannot be read, such as one whose index is invalid, are reported as unreadable with the reason.
