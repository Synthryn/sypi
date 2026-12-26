# Notebooks

Read and edit Jupyter notebooks (`.ipynb`, nbformat 4) from SyPi as the cells they are, not as one long JSON blob.

- **Tools** (each separately consented by the host): `notebook.read`, `notebook.edit`, `notebook.cell_code`.
- **Cards**: a read draws as a notebook: each cell is an `In [n]` input (code, rendered Markdown, raw text) with the `Out [n]` block it printed under it, and output pictures inline. An edit asks for approval showing the change as a diff, and its result card shows the diff again.

Nothing is downloaded and the package makes no network request. Paths are workspace-relative; a path (or a link) that leaves the workspace is refused.

## Install

```sh
sypi --plugin install notebook
```

Or open `/plugins` in a session, choose **Notebooks**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## notebook.read

| Input   | Meaning                                                                    |
| ------- | -------------------------------------------------------------------------- |
| `path`  | the `.ipynb` file                                                          |
| `start` | index of the first cell (default 0)                                        |
| `limit` | cells to return (default and ceiling: the `maxCells` setting)              |
| `id`    | return the cell with this id instead of a range; `start` is then not given |

The result has `path`, `revision` (a hash of the file, which `notebook.edit` needs), `language` (the kernel's), `nbformat`, `count` (cells in the file), `start`, `truncated`, a one-line `summary` and `cells`. Each cell has `index`, `id` (when the file has ids), `kind` (`code`, `markdown`, `raw`), `language`, `executionCount`, `source`, `sourceTruncated`, `outputs` (a list of `{kind, text}` where kind is `stream`, `result`, `display` or `error`) and `images` (how many pictures its outputs hold).

Outputs are summarized, not dumped: streams and results as text, an error as `Name: message` and the end of its traceback without terminal colours, a rich result as its plain-text form, and `image/png` and `image/jpeg` outputs saved as files under `outputDirectory` in the workspace (named by their content, never overwritten) and listed in `paths`, which SyPi draws inline.

Everything is bounded: long sources and outputs are cut to the settings below, a notebook is paged by `start` and `limit`, and the whole answer is cut to fit one 64 KiB host frame. When cells are left out the summary says which `start` continues.

## notebook.edit

| Input              | Meaning                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `path`             | the `.ipynb` file                                                                                                          |
| `action`           | `replace`, `insert` or `delete`                                                                                            |
| `index` / `id`     | the cell to replace or delete (exactly one of them); for `insert`, the position the new cell takes, or the cell it follows |
| `cellType`         | `code`, `markdown` or `raw`: the new cell's type (default `code`) or the type a replaced cell becomes                      |
| `oldText`          | replace and delete: the cell's current source, exactly as read                                                             |
| `newText`          | insert and replace: the new source                                                                                         |
| `expectedRevision` | the revision the last read returned                                                                                        |

Every call asks for the user's approval (`consent.everyCall`: no "for the session" or saved grant), and the approval shows the change as a diff of `oldText` against `newText`, headed with the path, action and cell. `oldText` is checked against the file, so the diff is the real change and a wrong or outdated one is refused.

A call is refused, and the file left as it was, when the file changed since `expectedRevision`, when `oldText` is not the cell's source, when the target is unclear or does not exist, or when the edit would change nothing. The file is checked again just before it is replaced (written whole to a temporary file next to it, then renamed).

Everything else in the file is kept: metadata (notebook and cell), the other cells and their outputs, cell ids (a new cell gets a random 8-hex id when the notebook uses ids, i.e. nbformat 4.5 or newer), the file's indent and final newline. A replaced code cell loses its outputs and run count because they no longer match the code (the `clearOutputsOnEdit` setting keeps them). JSON numbers are written the way JavaScript writes them (`1.0` becomes `1`), the only formatting a rewrite can change.

## notebook.cell_code

`path` and one of `index` / `id`. This package does not run code. It returns the cell's `language` and `code` with `delegate: "eval.run"`, to be run with `eval.run` from the code kernels package (`eval-kernel`), whose kernel keeps variables between cells. The summary says what to do when that package is not installed (tell the user to install it), warns about `%` and `!` lines (IPython magics the kernel does not understand), and refuses markdown and raw cells, empty cells and kernels other than Python and JavaScript. The kernel's output is not written back into the notebook.

## Package settings

Settings > Plugins tab > Package settings > Notebooks settings, as a JSON value for package `notebook` with origin `local:sypi-notebook`. Every field is optional:

| Name                 | Default          | Meaning                                                        |
| -------------------- | ---------------- | -------------------------------------------------------------- |
| `maxFileBytes`       | 20 MiB           | largest notebook read or written                               |
| `maxCells`           | 50               | cells one read returns at most, 1-500                          |
| `maxSourceChars`     | 4000             | characters kept of one cell's source, 100-40000                |
| `maxOutputChars`     | 1500             | characters kept of one output, 0-20000                         |
| `includeOutputs`     | `true`           | list outputs (and save their pictures) in a read               |
| `maxImages`          | 8                | pictures saved per read, 0-32                                  |
| `maxImageBytes`      | 8 MiB            | largest saved picture                                          |
| `outputDirectory`    | `.sypi/notebook` | workspace-relative folder for pictures (no `..`, no links out) |
| `clearOutputsOnEdit` | `true`           | a replaced code cell loses its outputs and run count           |

An invalid value refuses the call before anything is read.

The card's labels (`In [n]`, `Out [n]`, the cell count and number) are client settings under **Plugins** in SyPi's settings.
