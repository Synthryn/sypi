# Diagrams (diagrams)

The agent draws a diagram as a picture, shown inline in the conversation. A chat reply cannot render a fenced diagram block, so the plugin gives the model a tool that can: **`diagram.render`** takes Mermaid, Graphviz dot or PlantUML source and returns a PNG that the transcript draws under the tool card.

- **Mermaid** flowcharts (`graph` / `flowchart`, every direction, all common node shapes, link styles, labels, subgraphs, `style` / `classDef`), **state diagrams** (`stateDiagram-v2`, composite states, choices) and **sequence diagrams** (actors, activations, notes, `alt` / `loop` / `opt` / `par` frames, autonumber) are drawn by a **built-in renderer** that ships with the plugin. No browser, no runtime download, no network.
- Other Mermaid kinds (class, ER, gantt, pie, mindmap, ...) are drawn by **mermaid-cli (`mmdc`)** when you have it installed.
- **Graphviz dot** needs your installed `dot`; **PlantUML** (`@startuml`) needs your installed `plantuml`. The kind is detected from the source (`@start...` is PlantUML, `digraph x {` is dot, anything else Mermaid) unless the model names it.

Nothing is ever downloaded for you. When a renderer is missing the tool answers with what to install and the setting that points at it; the model passes that on or redraws the idea as a flowchart. A syntax error comes back as a result (`ok: false`, the line and the reason), so the model fixes the source and draws again.

## What you see

The tool result lists the picture's file in `paths`, which SyPi draws inline (a real image where the terminal supports graphics, as in Kitty). The summary says how it was drawn and how big it is.

## Colours follow your theme

The plugin cannot ask the client which theme is active, so the **`theme`** setting names it: one of SyPi's built-in themes (`synthryn`, `paper`, `midnight`, `mono`, `forest`, `ember`, `slate`) or the id of a theme file in your user themes folder (the plugin reads `<id>.json` there, including `extends`, and flattens translucent borders over the canvas). `background` and `accent` (`#rrggbb`) override the theme's canvas and accent; `transparent` leaves the canvas unpainted. The same palette themes the external renderers: dot gets graph, node and edge defaults ahead of the author's own attributes (which still win), PlantUML a root style, mermaid-cli its theme variables.

## Package settings

| Setting             | Meaning                                                                                              | Default    |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ---------- |
| `theme`             | Theme id for the colours (see above)                                                                 | `synthryn` |
| `background`        | `#rrggbb` canvas colour instead of the theme's                                                       | theme's    |
| `accent`            | `#rrggbb` accent instead of the theme's                                                              | theme's    |
| `transparent`       | Leave the canvas transparent                                                                         | false      |
| `scale`             | Pixels per drawing unit (1-4); sharpness                                                             | 2          |
| `textSize`          | Built-in renderer text size, units per font pixel (1-4)                                              | 2          |
| `maxWidth`          | A picture is shrunk to fit this many pixels wide (200-8000)                                          | 2400       |
| `maxHeight`         | ... and this many tall (200-8000)                                                                    | 2400       |
| `maxSourceChars`    | Longest source accepted (100-40000)                                                                  | 20000      |
| `mermaidEngine`     | `auto`: built-in for what it draws, `mmdc` for the rest; `builtin`: only built-in; `mmdc`: only mmdc | `auto`     |
| `mmdcPath`          | mermaid-cli program name or absolute path                                                            | `mmdc`     |
| `dotPath`           | Graphviz program name or absolute path                                                               | `dot`      |
| `plantumlPath`      | PlantUML program name or absolute path                                                               | `plantuml` |
| `mmdcBrowserConfig` | Puppeteer config file given to mermaid-cli (`-p`), for browsers that need flags                      | none       |
| `timeoutSeconds`    | Time an external renderer may take (5-120)                                                           | 30         |
| `cache`             | Reuse pictures for the same source and look                                                          | true       |
| `cacheMegabytes`    | Cache size (1-1024); least recently used go first                                                    | 64         |
| `guidance`          | Add one short instruction to each model request: draw diagrams with the tool, not a fenced block     | true       |

## Authority and privacy

- The manifest requests no capability. The tool is read-only: it writes only PNG files in the package's private data folder (`<state>/data/diagrams/cache`, named by a hash of the source and the look, pruned to `cacheMegabytes`). Nothing is written to your workspace and nothing is sent anywhere.
- External renderers run as child processes with a small fixed environment (not the runtime's), no shell, a time limit, an output size cap and the call's cancellation. PlantUML runs with `PLANTUML_SECURITY_PROFILE=SANDBOX`, which refuses its file-reading includes. mermaid-cli starts a headless browser the way it normally does; use `mermaidEngine: builtin` to keep Mermaid out of one.
- The `guidance` instruction costs about 45 tokens per request (declared in the manifest's prompt impact). Turn it off if you do not want the model steered towards the tool.

## The built-in renderer

Written for this plugin: a layered graph layout (longest-path ranks, barycentre ordering, least-squares placement, smooth curves, labels given their own room), a small anti-aliased rasteriser and PNG encoder, and an outline text face. It does not draw every Mermaid feature: no `click` links, markdown styling, icons or themes inside the source; a subgraph is a box around its members, and a node outside it may land inside it in a dense graph. Past 300 nodes (or 400 sequence steps) it refuses; use mermaid-cli for those.

### Font licence

Text uses the outlines of **JetBrains Mono** (Medium) for printable ASCII, flattened into `src/glyphs.ts` by `scripts/make-font.mjs`. JetBrains Mono is Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono), licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org). The outlines are embedded as data in the renderer, not distributed as a font, and are not renamed or sold separately. Characters outside printable ASCII are drawn as `?` (a few common ones, such as arrows, quotes and ellipsis, are mapped to ASCII).

## Build and test

```sh
pnpm run build          # at the repository root, once
cd plugins/diagrams
pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack
TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**" plugins/diagrams/test   # from the root
node scripts/qualify/run.mjs diagrams                                                                          # from the root: end to end with a scripted model
```
