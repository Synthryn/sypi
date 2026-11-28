# Dependency graph (optional)

`@sypi/dep-graph` is separately installed; core neither imports nor bundles it. It builds the import graph of the
workspace from source, without running any code, and shows it the way a web client would: a drawn graph around
a file, the import cycles, the most imported files, the files nothing imports and what may break if a file
changes. Nothing is downloaded and nothing leaves the machine.

## What it reads

| Language              | Imports read                                                                                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript/JavaScript | `import`/`export ... from`, `import "x"`, `require("x")`, `import("x")`. Relative paths, `./a.js` for `a.ts`, `index` files, `@/x` and `~/x` from the root or `src/`. Packages from `node_modules` are not nodes. |
| Python                | `import a.b`, `from a import b, c`, `from .x import y`, `from .. import z`; absolute names are looked up from the root, `src/` and each parent folder of the file.                                                |
| Go                    | `import "path"` and import blocks. A package whose path starts with a `go.mod` module name links to every non-test `.go` file in that folder.                                                                     |
| Rust                  | `mod x;` (to `x.rs` or `x/mod.rs`) and `use crate::`, `self::`, `super::` paths, including `{a, b}` groups, to the deepest module the path names.                                                                 |

This is a reader, not a compiler: comments are cut by pattern, build-tool aliases other than `@/` and `~/`
are not known, and a Rust `use` of an item points at the module that holds it. Files git ignores are left out
(outside a repository the exclude globs apply to a plain walk).

## What it adds

| Surface      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/imports`   | A panel: a picture of the focused file with its importers to the left and its imports to the right, arrows from importer to imported; what breaks if it changes (every file that imports it, through others too, by level); the most imported files as a table; import cycles; files nothing imports. `/imports [file] [in\|out\|both] [depth]` sets the focus from the message; with no file the most imported one is shown. |
| `deps.query` | Read-only. `file` (a path, or the end of a unique one), `direction` (`out`, `in`, `both`), `depth` (1 up to `maxDepth`). Without `file`: an overview with cycles, the most imported files and the files nothing imports. The answer always fits one host frame.                                                                                                                                                               |

## The panel

- **The picture** is a PNG drawn locally with the diagrams plugin's canvas and written to the plugin's data folder
  under `graph/`: the focused file in the middle, one column per level. A file in an import cycle has a thick
  outline and the loop's arrows are drawn in the cycle colour. A column past `nodesPerColumn` files ends with
  `+N more`. A client that cannot show pictures, or `image: false`, gets indented text. The client draws a picture at most as wide as its setting _Images > Maximum columns_: raise it, or lower `depth`, `columnWidth` or `nodesPerColumn`, for a larger graph.
- **What breaks if this changes** lists dependents by level up to `maxDepth`, with buttons that put a prepared
  question in the message (nothing is sent) or copy the path.
- **Focus**: type a file, choose the direction and the levels, or pick one of the most imported files.

## Package settings

Set under Plugins → Review package settings; every field is optional.

| Setting                                                      | Meaning                                                                                 | Default                                                                      |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `enabled`                                                    | Whether the tool and the panel work                                                     | `true`                                                                       |
| `depth` `maxDepth`                                           | Levels followed by default (1-6) and the most a call may ask (1-12)                     | 2 6                                                                          |
| `direction`                                                  | What the panel follows: `both`, `in` or `out`                                           | `both`                                                                       |
| `languages`                                                  | Any of `ts` (also JavaScript), `py`, `go`, `rs`                                         | all four                                                                     |
| `include` `exclude`                                          | Globs (`*`, `**`, `?`) on workspace paths; empty `include` is every file                | none; `node_modules`, `dist`, `build`, `vendor`, `target`, `.venv`, `*.d.ts` |
| `entryPoints`                                                | Globs of files nothing imports on purpose; left out of the orphan list                  | `main.*`, `index.*`, tests, `__init__.py`, `lib.rs`                          |
| `maxFiles` `maxFileKiB`                                      | Files read (100-50000) and the size past which one is skipped                           | 5000 512                                                                     |
| `topRows` `cycleRows` `orphanRows`                           | Rows of the most-imported table, the cycle list, the orphan list (0 hides the last two) | 10 8 20                                                                      |
| `nodesPerColumn` `listFiles`                                 | Files in a picture column (3-30) and per side in a text answer (5-400)                  | 12 100                                                                       |
| `image` `columnWidth` `rowHeight` `theme`                    | Draw a picture; its column width and row height in pixels; `dark` or `light`            | `true` 210 40 `dark`                                                         |
| `focusColor` `dependentColor` `dependencyColor` `cycleColor` | Picture colours (`#rrggbb`)                                                             | amber, green, blue, red                                                      |
| `keepImages`                                                 | Pictures kept in the data folder; the oldest go first (1-20)                            | 4                                                                            |
| `impactPrompt` `impactLabel` `copyLabel`                     | The prepared question (`{file}`) and the button texts                                   | see the panel                                                                |

## Safety

- Read-only: source files are read as text and parsed with patterns; no file is executed, imported or written
  (apart from the pictures in the plugin's data folder). Links are not followed in a plain walk, files over
  `maxFileKiB` are skipped, `git` runs with a fixed argv and no optional locks.
- A file is parsed again only when its size or modification time changed. No timers run at idle: the panel
  redraws when you act.

## Build and install

```sh
cd plugins/dep-graph
pnpm install --force && rm -f pnpm-lock.yaml
pnpm run build
pnpm run pack
```

In SyPi's plugin manager review and approve `sypi-dep-graph-0.1.0.tgz` and its SHA-256 digest. Enable the
tool for a profile; installation is not a permission grant. Requires Node 22.23.2; `git` on `PATH` is used
when present.
