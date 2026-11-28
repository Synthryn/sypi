# Theme pack package

Optional, separately installed `@sypi/theme-pack`; absent from the core artifact and startup. Requires Node 22.23.2 and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies and makes no network request.

## Build and install

From a prepared SyPi checkout, run the canonical `pnpm run build` first. Then:

```sh
cd plugins/theme-pack
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-theme-pack-0.1.0.tgz` and its SHA-256 digest. No restart is required for install or removal of the package itself.

## Themes

Sixty-three light and dark themes (thirty-nine recreated palettes plus twenty-four original ones), listed grouped by scheme in the `/themes` preview.

- **Dark:** GitHub Dark, Dimmed and High Contrast; Nord; Catppuccin Mocha, Macchiato and Frappé; Tokyo Night and Storm; Gruvbox Dark; Rosé Pine and Moon; Dracula; Solarized Dark; One Dark; Kanagawa Wave and Dragon; Everforest Dark; Ayu Dark and Mirage; Monokai; Nightfox and Carbonfox; Material Oceanic and Palenight; High Contrast Dark.
- **Light:** GitHub Light; Catppuccin Latte; Tokyo Night Day; Gruvbox Light; Rosé Pine Dawn; Solarized Light; One Light; Kanagawa Lotus; Everforest Light; Ayu Light; Dawnfox; Material Lighter; High Contrast Light.
- **Original, dark:** Midnight Ink, Obsidian, Ember, Forest Night, Abyss, Plum Dusk, Slate Storm, Copper, Aurora, Graphite, Cherry Noir.
- **Original, light:** Paper, Daylight, Sand Dune, Mint Cream, Lavender Mist, Rose Quartz, Sky Glass, Cloud Grey, Citrus.
- **High contrast, second pair:** High Contrast Midnight (dark) and High Contrast Cream (light).
- **Colour-blind safe pair:** Colour-blind Safe Dark and Light state their own semantic colours: success is blue and danger is orange (Okabe-Ito hues), never green against red.

  Each is a standalone user-theme file (`<id>.json`: id, name, scheme and authored colour roles; derived roles such as the semantic colours come from SyPi's own theme resolver) and passes the same WCAG AA checks as the built-in themes: body, secondary and semantic text on every surface, accent label, approval buttons and diff rows.

## Icon packs

Three extra icon packs install into `<themes folder>/icons/<id>.json`, next to the themes: **Outline** (open shapes), **Heavy** (solid marks) and **Tags** (bracketed letters for tools and files, no symbol font needed). Choose one with **Settings > Appearance > Icons > Icon pack** (`appearance.icons`, e.g. `outline`); SyPi watches the folder, so no restart. A pack file is `{ "id", "name", "icons": { "<icon>": "<glyph>" } }` where `<icon>` is a theme icon (`success`), a setting path (`todos.glyphs.done`, `tools.icons.bash`) or a file glyph (`file`, `folder`, `fileCode`...). A glyph a pack leaves out is drawn in unicode; a glyph you set yourself, or override in `appearance.iconOverrides`, is never replaced by a pack.

## Attribution

The palettes are recreated from each project's published colour values (the authored roles are mapped onto SyPi's design tokens, and some secondary-text and accent shades are nudged to reach WCAG AA, so they are close to, not identical with, the originals). Catppuccin, Tokyo Night, Gruvbox, Nord, Rosé Pine, Dracula, Solarized, One (Atom), Kanagawa, Everforest, Ayu, GitHub Primer, Nightfox and Material Theme palettes are published under the MIT licence by their respective authors; Monokai is the long-published editor palette; the high-contrast themes are original. The original themes and icon packs are by SyPi. No theme code is bundled, only colour values.

## Use

`/themes [folder]` previews, then (on approval) installs the pack into SyPi's user themes folder; SyPi watches that folder, so the themes show up without a restart.

- **Folder:** the folder SyPi reads its user themes from (the **User themes folder** setting, default `<SyPi home>/themes`) is handed to the plugin by the runtime (`SYPI_PLUGIN_THEMES_DIR`), so `/themes` needs no argument. An older runtime that provides none falls back to the folder beside SyPi's state; pass an absolute folder with `/themes /path/to/themes` to override.
- **Preview and approval:** shows each theme as _will be added_, _already installed_ or _kept (your own file)_. Nothing is written until you press **Install themes**; **Discard** drops it.
- **Safety:** only missing files are created (exclusive create). A file you edited or created with the same name is never replaced; reinstalling an unchanged pack is a no-op. Nothing outside the chosen folder is touched.
- **Choosing a theme:** SyPi watches its themes folder; `/themes` installs into it (the folder SyPi resolved, including a custom "User themes folder") and the new themes appear in Settings > Appearance (or set `theme.id`) without a restart. To remove a theme, delete its file.

## Authority

The manifest requests only `presentation.publish`. SyPi's host protocol has no file-write effect, so the package writes the previewed theme files itself, after a button press. SyPi does not sandbox arbitrary Node process code; this package writes only `<id>.json` files for its themes in the one previewed folder.
