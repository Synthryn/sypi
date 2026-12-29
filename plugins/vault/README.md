# Note vaults

Reads and writes folders of Markdown notes (Obsidian-style vaults) as the `@vault` address. Optional: it is in no default bundle but `writer`. Nothing leaves the machine.

## Install

```sh
sypi --plugin install vault
```

Or open `/plugins` in a session, choose **Note vaults**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Package settings

| Setting        | Meaning                                                                                            | Default |
| -------------- | -------------------------------------------------------------------------------------------------- | ------- |
| `vaults`       | Absolute folders (or `~/...`), up to 20. Each is a vault named after its folder (`-2` if repeated) | none    |
| `dailyFolder`  | Folder inside a vault holding `YYYY-MM-DD.md` daily notes; empty is the vault root                 | empty   |
| `maxNotes`     | Notes read per vault by whole-vault operations                                                     | 20000   |
| `maxNoteBytes` | Larger notes are skipped by whole-vault operations                                                 | 1048576 |

Hidden folders (`.obsidian`, `.trash`) are never listed, read or written.

## Reading (`address`, read-only consent)

- `@vault` lists the vaults; `@vault/<vault>` and `@vault/<vault>/<folder>` list notes and folders; `@vault/<vault>/<note>` reads a note (`.md` optional).
- On a note, `?op=` is `outline`, `backlinks`, `links`, `tags`, `properties`, `tasks` or `wordcount`.
- On a vault, `?op=` is `search&q=<words>`, `tags`, `tag&name=<tag>` (nested tags count), `tasks[&status=open|done|all]`, `orphans` (no note links to them), `unresolved`, `daily[&date=YYYY-MM-DD]`, `recents` or `properties[&key=<name>]`. Lists take `&limit=<n>`.

Links are `[[note]]`, `[[folder/note|alias]]`, `[[note#heading]]`, embeds and relative Markdown links. Tags are `#tag` in the text and `tags` in the front matter. Code blocks and inline code are ignored. Front matter is the simple `key: value`, `[a, b]` and `- item` form, not full YAML.

## Writing (`address-write`, asks on every call)

Writing `@vault/<vault>/<note>` creates or replaces one `.md` note with the given text. A path with `..`, an absolute path, a hidden folder, or a route through a symlink that leaves the vault is refused, so a write cannot reach outside the vault folder. Parent folders are created as needed.
