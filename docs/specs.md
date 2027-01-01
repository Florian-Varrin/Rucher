# Spec index

A spec is a folder of files in any format. An index next to them, `rucher-index.yaml`, lists what each one holds, so that a reader can open one file or one section instead of all of them. Rucher reads the index and never writes into a spec file.

Folders are attached, checked and compared with [`rucher spec`](#commands). Agents and the session are given a map of them and read them with `spec_read`.

```yaml
# specs/rucher-index.yaml
version: 1
revision: 45
ignore: [assets, drafts/old.md, '**/*.png']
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
| `ignore`   | no       | files and folders left out of the index on purpose, relative to the spec folder       |
| `entries`  | yes      | the list of files, in the order they are to be shown                                  |

Every file of the folder that no entry lists is reported, whatever its type, except the index, dotfiles, `node_modules` and what `ignore` names. An item is a path, in which `*` stands within one name and `**` across folders: `*.png` is the PNG files at the root, `**/*.png` those at any depth, `images/**` all that `images` holds. A folder that is named, or whose whole content is, covers all it holds. There is no `!` and there are no braces. Quote a pattern that starts with `*`, which YAML would read as an alias. `ignore` changes nothing in what can be read.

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
- a path, an id, a section title of one entry, a dependency or an ignored path listed twice;
- a dependency no entry has, or a cycle.

Whether the files and headings exist is not part of this check: [`rucher spec index`](#commands) also checks them.

When the index of a folder Rucher has already read becomes invalid, readers stay on the last valid one: the map, `spec_read` and the Specs panel say so in one line, and `spec_read` still reads the files as they are now. `import` and `index` refuse the invalid index, and so is a folder never read while valid. A removed index is not replaced.

## Spec folders

A spec folder is attached at three levels, and they add up: an agent gets the workspace's folders, then its session's, then its own, each folder once. The workspace's are listed in [`workspace.json`](workspaces.md):

```json
{ "specs": ["~/code/shop-api/specs", { "path": "/data/shop-spec", "index": "index.yaml" }] }
```

A path is absolute or starts with `~`. The index is a file at the root of the folder, `rucher-index.yaml` unless `index` names another. A session's or agent's folders are kept in Rucher's database, and need a readable index to be attached. A detach, an archive or a purge keeps the folder in that database, with the place it last had, so the attachment is not lost. Sessions that are past or dormant keep theirs attached.

## Reading

- `id` gives the whole file of an entry, `id#start of a title` one section of it, listed in the index or not.
- A section runs from the first heading whose text starts with the title and goes on with no more of its last word or number (`1` takes `1 Rules` over `10 Ten` or `1.5 Later`), else from the first that starts with it, to the next heading of the same or a higher level. Files are read as CommonMark: a `#` in a code block, an HTML comment or the frontmatter is no heading, and neither is a heading inside a list or a quote.
- An unknown entry or title is an error that lists the entries or headings there are.
- When several folders hold an id, the folder has to be named, with its index when it is attached with two.
- A file is read only when it really is in its folder: a link or `..` leading out is refused.

The only file Rucher writes in a spec folder is its index, once you [accept one](#writing-an-index).

## The map

Instead of the files, a reader is given one line per entry (id, type, status, description, path, `depends`) and per listed section, folder by folder:

- the session's own, when its conversation starts, resumes or is compacted: the workspace's and the session's folders;
- an agent, in its brief: those, then its own.

A map holds 8,000 characters at most, and less for a session that has much else to be told as it starts. Past that, section lines are left out one at a time, deepest first and spread across the files; the files stay. Sections named in an agent's brief stay as long as they fit, including every section of an entry named whole. One line says how many sections are missing, and to open a file with `spec_read` of its id or to `search` a word. If the files themselves do not fit, entries go from the first folders on, those named in the brief last, and the line says that `spec_read` of an unknown ref lists every id. A description longer than 300 characters is shortened. A folder that cannot be read is listed with the reason.

The orchestrator of a job gets its map in its brief too. An agent that writes a plan is also told, when specs are attached, to read the entries its task needs first and to put the useful ones in each step's `refs`.

A folder attached or detached later shows in the next map, and a session of the [Rucher server](server/sessions.md#server-sessions) does not wait for it, as [below](#while-a-session-is-open). After a detach `spec_read` no longer finds its entries, though a conversation still holds the old map and what it already read, and what was read from it counts as removed.

## While a session is open

The [Rucher server](server/sessions.md#server-sessions) compares what each reader was last given with the folders as they are, so a folder attached or an index changed by the CLI, the app or by hand counts the same. It reads a file again only when its date or size moved, starts no turn and interrupts no one.

- The session gets the map of a folder attached since its own, and, when an index changes, the lines of the entries added or changed and the ids removed. It gets them with your next message or its next tool result.
- A session or an agent, orchestrator included, that read a piece or was given it in a brief is told in one line which pieces have changed or are gone since, once per change: with its next tool result, or with the next message it gets when it is at rest. Who read one section is told nothing of the others. A piece told as gone that comes back as it was read is said to be back, and what a message carried is told again when that message is taken back unread.

`spec_read` of a piece counts it as read anew. An interactive session gets none of this before its conversation is compacted or resumed.

## `spec_read`

The [MCP tool](reference/mcp.md) that reads one piece: `ref` (`id` or `id#start of a title`), `agent` (the reader's name, to reach its own folders; filled in for an agent the server runs), `folder` and `index` (when several folders hold the id), `part`. The answer is headed by the revision, the status, the file and, for a section, its lines.

`search` finds a word or a phrase in the attached spec files: case, accents, apostrophes and quotes aside, and a phrase may wrap over lines of a paragraph. A limited number of hits come with the total, spread across the files, each with its section, the line where the match starts, and the text around it. When several folders hold the id, the hit names the folder. A folder or file that cannot be read is said, and so is a search through a last valid index. `ref` or `folder` narrows the search. Seeing a hit is not a read; opening the section is. Search the spec with this, not in its files.

A file or section over 20 kB comes in numbered parts: the first answer says how many there are, and `part` asks for the next ones. A part ends after a line, a tag or a space where it can, and the parts joined give the whole text back. The first part is what counts as the read: a later one says when the file changed since it, and the parts then have to be read again.

## In a brief

A plan step's `brief.refs`, or a `doc` attachment of a launch, may name a piece of a spec as `id` or `id#start of a title`, seen from the workspace's and the session's folders (at the brief, the agent's own too). The server puts a step's pieces in the brief of every review, verify or fix about it, and joins what the launch adds. Once a folder is attached, anything that is no absolute path or link is read as such a name, in this order: an entry of that id; else a file of that relative path in a repo of the workspace, which stays a file; else it is refused. Without a folder it is listed as written. A launch's `doc` that is an existing file stays a file unless an entry has its name.

- The brief carries the piece with the author's revision and the whole title of the section's heading, and it counts as read by the agent once the brief has gone to it: a resumed agent is sent none. The [size rule of attached files](references.md) applies (4 kB per item, 16 kB per brief, shared with them): past it the brief names the piece and the agent reads it with `spec_read`.
- An unknown entry or title is told when the brief is written: the plan check names its line, a launch or a launch proposal is refused with the list of what there is.
- An entry or section removed since is listed in the brief as missing, with the reason; a folder that cannot be read is named there.
- A ref cannot say which folder it means. When two folders hold the id, a new launch or plan is refused: name the file by its absolute path, or rename the entry. A brief already written points to `spec_read` with its `folder`.
- `agent.context` lists each piece with the revision the agent was given, also once the piece is gone.

## In the app

The Specs panel, at the bottom of the right column (`/gui:specs` shows it, opening that column when it is hidden), lists the specs of the selected session, its agents' included, one line each with its name; outside a session, those of the workspace. `See all` shows every group: this session, the workspace, the other sessions and their agents (archived sessions aside), and what was detached; a second click goes back. In a session, a line such as `+ 2 from workspace · 1 detached` opens the same view. A click on the panel's header folds it, which then says how many specs are attached, and the bar above it resizes it.

A click on a line unfolds its path, its buttons and its entries, with its revision, the pieces that changed or are gone since a session or an agent read them and did not read again, whole or in part (with who and at which revision), the entries whose description may be out of date, the files the index leaves out, and what `rucher spec index` reports as errors. A folded line with a problem carries a mark. An entry opens in a reading window, which counts as no read: Markdown rendered, any other text file as plain text, and in the desktop app an HTML file in the browser.

The buttons are `Move to this session`, `Move to workspace` and `Detach`; a detached spec has `Reattach`, which puts it back where it was, and `Remove from list` once unfolded. A spec whose folder is gone can only be detached, and a detached one only removed from the list. Detaching, moving and removing from the list act at once, with `Undo` for about 8 seconds; undoing a detach works even when the folder is gone or its index invalid. When agents at work would lose the spec, the line names them and asks for `Detach anyway` (or `Move anyway`) or `Keep it`. `+` shows the form that attaches a folder, by its path, the folder picker or a drop on the panel (the last two in the desktop app), to the selected session or to the workspace. For the workspace, only the `specs` key of `workspace.json` changes. A folder without an index, or with an invalid one, is refused with the reason, which closing the form clears. The palette's `gui:spec-attach`, `gui:spec-move` and `gui:spec-detach` show the panel on the matching control.

`Regenerate these entries`, and `Create the index`, offered when a folder without an index is refused, start a [`spec-index` agent](#writing-an-index) on the selected session at once, without a turn of its conversation; `Create the index` attaches the folder at the level chosen once you accept. A refusal shows in the panel with its reason, and a folder whose agent is still open gets no second one. Nothing is regenerated on its own.

## What changed

Each time it reads an index, Rucher keeps a hash of every entry and listed section, in its database. A folder can then be compared with an earlier revision, or with a date when the index has none: entries and sections added, removed or modified, and entries whose file changed but not their description.

- Only a revision Rucher has read can be compared with. A date (`2026-01-31`) can be given for a spec without revisions; one from before the first read means that first state.
- A revision stands for what it held when Rucher first read it, so a file edited without a new number still shows as changed since it.
- Each session and agent also keeps what it read, and can ask which of those pieces have changed or are gone. Those of a folder that cannot be read, such as one whose index is invalid, are reported as unreadable with the reason.

## Commands

| Command                            | Effect                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| `rucher spec import <folder>`      | attaches the folder to the session, or with `--agent` to one agent; without an index, see below |
| `rucher spec remove <folder>`      | detaches it and keeps the folder as detached; asks for no confirmation                          |
| `rucher spec index [<folder>]`     | checks the index of the folder, or of each attached one, against its files                      |
| `rucher spec diff [--since <rev>]` | what changed since a revision or a date; without `--since`, the last change Rucher saw          |
| `rucher spec regen [<id>…]`        | prints the request that redoes these entries, by default those that need it                     |
| `rucher spec skill [<folder>]`     | prints the skill that writes a spec, or writes it to `<folder>/rucher-spec/SKILL.md`            |

Without ids, `regen` takes the index's problems and, for an attached folder, the entries whose file changed since their description was written.

`--index <name>` names an index other than `rucher-index.yaml`. `index` reports as errors a listed file that is missing and a title no heading starts with, and as warnings the files the index leaves out. With a folder, it needs no workspace.

## Writing an index

**Where the spec is written.** The skill from `rucher spec skill` writes a spec and its index together, without Rucher installed: put its `rucher-spec` folder in a ZIP to upload it to Claude web or Desktop.

**For an index to create or redo.** The [app](#in-the-app) starts the agent itself. In a terminal, `rucher spec import`, on a folder without an index, attaches nothing and prints a request to paste into your session, which launches it; `rucher spec regen` prints one when you ask. It is a `spec-index` agent: cold, read-only, Sonnet at medium effort unless [the run config](config.md) says otherwise (`run.spec-index`). Rucher briefs it from the folder, and it hands in the whole index as one YAML block of its report.

The hand-in is refused while the block is no valid index, names a missing file or heading, drops the `revision`, or changes what the request did not name. Then the index waits for you, with a note (in a terminal session, the main agent's to pass on) of the files it no longer lists and the comments it loses:

- **Accept**: Rucher writes the file, attaches the folder where `import` asked (the session, or `--agent`), and closes the agent. In a terminal session the main agent asks you and calls `spec_accept`.
- **Send back**: say what to change; the agent starts again from the index as it is now.
- **Close**: nothing is written.

An index changed, or created, since the agent started is never overwritten: nothing is written, and you send it back. What you wrote or removed by hand then stays as it is, the entries the agent was asked to redo included: a hand-in that loses or alters it is refused. While your file cannot be read as an index, fix it before sending back.

Rucher writes no other file of the folder. An index that is a link stays one: the YAML file it points to, inside the folder, is written.
