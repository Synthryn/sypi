# Documentation generator

The plugin drafts documentation
from what the repository already says: a README, doc comments for exported symbols that lack them, a
changelog entry from the staged diff, and an architecture overview of a folder. Every draft is a diff in
the panel; nothing is written until you approve that file in the host's approval dock. It makes no model
calls and adds no prompt text beyond the two tool descriptions.

## Install

```sh
sypi --plugin install docs-gen
```

Or open `/plugins` in a session, choose **Documentation generator**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## `/docs-gen` (aliases `/gendocs`, `/document`)

| You type                     | What happens                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `/docs-gen`                  | Opens the panel idle: pick what to draft and name a path                             |
| `/docs-gen readme [path]`    | Drafts `README.md` (or the Markdown file `path`): install, usage, scripts, structure |
| `/docs-gen api <path>`       | Drafts doc comments for undocumented exported symbols in a file or under a folder    |
| `/docs-gen changelog-entry`  | Drafts a `CHANGELOG.md` entry from what is staged in git (`changelog` also works)    |
| `/docs-gen explain [folder]` | Drafts `<folder>/ARCHITECTURE.md`: languages, entry points, shared modules, imports  |

A file's context menu has **Draft docs**, which puts `/docs-gen api <path>` in the message. The panel also
has a **Draft** choice and a **File or folder** field, so on a phone you can pick and type instead of
composing a command.

## The panel

A badge row (drafts, comments, drafts that cannot be written or already match the file), what the draft is made of, a table of the
symbols that get a comment (`api`), then one group per file with the **diff** and **Apply to \<file\>**.
**Apply all drafts** writes every file that can be written. After a write the panel drafts again, so it shows
what is left. **Copy draft** copies the first draft's text.

Applying goes through the host's approved `workspace.write`: the dock shows the diff and asks per file, and
the write is bound to the digest of the file that was read, so a file that changed since the draft is
refused rather than overwritten. A draft is not offered when the file is larger than `sampleBytes`, is not
valid UTF-8, or the result is over 24 KiB (the most one approved write holds).

## `api`: which symbols, in which style

| Language               | Counts as exported                                                 | Documented when                               | Styles                          |
| ---------------------- | ------------------------------------------------------------------ | --------------------------------------------- | ------------------------------- |
| TypeScript, JavaScript | `export` function, class, interface, type, enum, const (arrow too) | a `/** */` block sits directly above          | `tsdoc` (`@param x -`), `jsdoc` |
| Python                 | public `def`, `async def`, `class`, and methods of public classes  | a string is the first statement of the body   | `google`, `numpy`               |
| Go                     | capitalised `func`, method, `type`, single `const` and `var`       | a `//` comment line is directly above         | `godoc` (starts with the name)  |
| Rust                   | `pub` items (`pub(crate)` is not), in `impl` blocks too            | `///`, `/** */` or `#[doc]`, above attributes | `rustdoc` (`# Arguments`, …)    |

The scanners are line-based, with no parser dependency: bracket-aware signatures, decorators and attributes
skipped, Python docstring bodies not mistaken for code. Test files (`*.test.ts`, `_test.go`, `test_*.py`) and
`.d.ts` files are skipped. Overloads count once. Comments keep the file's line endings.

The first draft comes from the name and signature only (`loadUserById(id)` becomes "Loads user by id." with
`@param id - The id.`). It is a starting point: ask the model to improve it with `docs_gen_apply`, or edit it
after applying.

## README rules

Sections are read from `package.json` (name, description, scripts, `bin`, repository; the package manager
follows the lockfile), `pyproject.toml`, `Cargo.toml`, `go.mod` and a `Makefile`. A section the plugin
generated carries `<!-- docs-gen:install -->` (or `usage`, `scripts`, `structure`) under its heading. On an
existing README:

- a missing section is appended;
- a section with the marker is refreshed (running again changes nothing);
- a section without it is **kept**: it is hand-written, and the panel says so.

## Changelog rules

`git diff --cached` (read-only, no hooks or fsmonitor) sorts staged files into **Added**, **Changed** and
**Removed** (a rename is `Rename a to b`). Tests, docs and lockfiles fold into one line each; more than six
files in a category group by folder. The lines go under `## [Unreleased]` in Keep a Changelog form, joining an
existing subsection and never repeating a line.

## Model tools

| Tool               | What it does                                                                                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs_gen_missing` | Read-only. Lists undocumented exports of a file or folder: path, line, name, kind, language, signature. Arguments: `path`, `limit`.                                                                                     |
| `docs_gen_apply`   | Proposes doc comments for one file: per symbol a `summary`, optional `params` and `returns`. The plugin renders them in your style and asks the host to write the file, so you see the diff and approve, on every call. |

`docs_gen_apply` writes nothing on its own: a declined write returns `status: "declined"`. Entries that name
a symbol that is missing or already documented come back in `unmatched`.

## Settings

Every field is optional (Settings > Plugins tab > Package settings > Documentation generator settings).

| Setting                                  | Default                                                                                  | Meaning                                                                |
| ---------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `styles`                                 | `typescript: tsdoc`, `javascript: jsdoc`, `python: google`, `go: godoc`, `rust: rustdoc` | Doc comment style per language (`tsdoc`/`jsdoc`; `google`/`numpy`).    |
| `maxFiles`                               | `8`                                                                                      | Most files one `api` run drafts or lists (1-40).                       |
| `maxSymbols`                             | `200`                                                                                    | Most symbols one run drafts or lists.                                  |
| `includePrivate`                         | `false`                                                                                  | Also document `_name` in Python and lower-case names in Go.            |
| `ignore`                                 | `.git`, `node_modules`, `dist`, `build`, `target`, `vendor`, `__pycache__`, `.venv`      | Names (with `*`) a scan never enters; hidden names are always skipped. |
| `sampleBytes`                            | `65536`                                                                                  | Most bytes read from a file.                                           |
| `explainFiles`                           | `400`                                                                                    | Most files `explain` and a folder `api` run look at.                   |
| `tableRows`, `diffKiB`                   | `30`, `12`                                                                               | Panel size: table rows and the diff preview.                           |
| `runLabel`, `applyAllLabel`, `copyLabel` | English                                                                                  | Button labels.                                                         |

## Limits

- Only top-level exports and public methods are found; nested or computed declarations are not.
- One approved write holds a file of at most 24 KiB, so a bigger source file cannot be documented in one go.
- `explain` follows imports in TypeScript/JavaScript (relative), Python (relative and top-level modules) and
  Rust (`mod`, `use crate::`); Go files are listed with their package comment but not linked.
- The explain table lists the first 60 files; the rest are counted.
