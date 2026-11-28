# Bundle size (optional)

`@sypi/bundle-size` is separately installed; core neither imports nor bundles it. It reads the size of a
JavaScript build and shows it the way a web client would: totals with gzip and brotli, a drawn treemap, the
largest modules, packages bundled twice, output files, and what changed against a saved baseline, with budget
limits that turn a regression red. Nothing is downloaded and nothing leaves the machine.

## What it reads

| Source                                    | How it is found                                                                                                                                                                   |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| esbuild metafile (`--metafile=meta.json`) | Bytes each input adds to each output. The output files are measured on disk, when present, for real gzip and brotli.                                                              |
| webpack `stats.json` (`webpack --json`)   | Assets give the sizes, modules the contents; a concatenated module is replaced by the modules inside it. Webpack reports source sizes per module, so module sizes add up to more. |
| rollup / Vite visualizer raw data         | The `raw-data` template of the rollup treemap plugin: rendered, gzip and brotli size per module, so every number is measured.                                                     |
| A build folder (`dist`, `build`, `out`)   | Every file is measured with gzip and brotli; each file is a "module". Used when no stats file is found, or when `/bundle <folder>` names one.                                     |

The first readable file of the `statsFiles` setting wins, then the first folder of `distDirs`. Source maps
(`ignoreExtensions`) are left out of the totals. A stats file that is none of the shapes is skipped and the
refusal says why.

## What it adds

| Surface         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/bundle`       | A panel: badges for total, gzip, brotli, the change and the budget verdict; a treemap picture (a rectangle per package or folder, a tile per module; a module that grew is outlined in the regression colour, one that shrank in the improvement colour); budgets; changes since the baseline; largest modules; duplicated packages with versions and wasted bytes; output files. `/bundle [stats file or folder]` picks the source, `/bundle baseline` saves the build as the baseline, `/bundle baseline clear` removes it. |
| `bundle.report` | Read-only. `source` (stats file or folder), `top` (rows per list, 1-50), `compare` (false leaves the baseline out). The answer always fits one host frame; budgets read `OK` or `OVER`.                                                                                                                                                                                                                                                                                                                                       |

The baseline is a small JSON file in the plugin's data folder (`baseline/baseline.json`) holding the totals and
the 5000 biggest modules. The panel's buttons save and clear it; the tool never writes.

## Package settings

Set under Plugins → Review package settings; every field is optional.

| Setting                                              | Meaning                                                         | Default                                             |
| ---------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------- |
| `enabled`                                            | Whether the tool and the panel work                             | `true`                                              |
| `statsFiles` `distDirs` `ignoreExtensions`           | Where a build is looked for, and endings left out of the totals | `meta.json`, `stats.json`, ...; `dist`, ...; `.map` |
| `maxStatsMiB` `maxFiles` `maxCompressMiB`            | Largest stats file, files in a folder, largest file compressed  | 32 5000 16                                          |
| `brotliQuality`                                      | 1-11; 11 is what a CDN usually serves and the slowest           | 11                                                  |
| `units`                                              | `binary` (KiB, MiB) or `decimal` (kB, MB)                       | `binary`                                            |
| `topModules` `topDuplicates` `topChanges` `topFiles` | Rows of each table (0 hides the last three)                     | 12 10 10 8                                          |
| `groupDepth`                                         | Folder levels that make a treemap group outside node_modules    | 2                                                   |
| `budgetTotalKiB` `budgetGzipKiB` `budgetBrotliKiB`   | Budgets in KiB; 0 is off                                        | 0                                                   |
| `budgetModuleKiB`                                    | No single module over this many KiB; 0 is off                   | 0                                                   |
| `maxGrowthPercent`                                   | Largest growth of the total against the baseline; 0 is off      | 5                                                   |
| `image` `imageWidth` `imageHeight` `maxTiles`        | Draw the treemap; its size in pixels; tiles drawn at most       | `true` 880 400 300                                  |
| `labelPixels` `theme`                                | Label height in pixels; `dark` or `light`                       | 9 `dark`                                            |
| `palette` `regressionColor` `improvementColor`       | Group colours and outline colours (`#rrggbb`)                   | eight colours, red, green                           |
| `keepImages`                                         | Pictures kept in the data folder; the oldest go first (1-20)    | 4                                                   |
| `askPrompt` `askLabel` `saveLabel` `clearLabel`      | The prepared question and the button texts                      | see the panel                                       |

A client that cannot show pictures, tables, code or badges gets plainer nodes. The client draws a picture at
most as wide as its setting _Images > Maximum columns_.

## Safety

- Read-only on the project: stats files and builds are read as data, nothing is executed, imported or written
  (apart from the treemaps and the baseline in the plugin's data folder). A named source must be inside the
  workspace once links are followed; a folder walk never follows links and skips dot files.
- Files over `maxStatsMiB` or `maxCompressMiB` are skipped, not read. A file is compressed again only when its
  size or modification time changed. No timers run at idle: the panel redraws when you act.

## Build and install

```sh
cd plugins/bundle-size
pnpm install --force && rm -f pnpm-lock.yaml
pnpm run build
pnpm run pack
```

In SyPi's plugin manager review and approve `sypi-bundle-size-0.1.0.tgz` and its SHA-256 digest. Enable the
tool for a profile; installation is not a permission grant. Requires Node 22.23.2.
