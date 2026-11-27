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

GitHub Dark, GitHub Light, Nord, Catppuccin Mocha, Catppuccin Latte, Tokyo Night, Solarized Dark and Solarized Light. Each is a standalone user-theme file (`<id>.json`: id, name, scheme and authored colour roles; derived roles such as the semantic colours come from SyPi's own theme resolver) and passes the same WCAG AA checks as the built-in themes: body, secondary and semantic text on every surface, accent label, approval buttons and diff rows.

## Use

`/themes [folder]` previews, then (on approval) installs the pack into SyPi's user themes folder; SyPi watches that folder, so the themes show up without a restart.

- **Folder:** the folder SyPi reads its user themes from (the **User themes folder** setting, default `<SyPi home>/themes`) is handed to the plugin by the runtime (`SYPI_PLUGIN_THEMES_DIR`), so `/themes` needs no argument. An older runtime that provides none falls back to the folder beside SyPi's state; pass an absolute folder with `/themes /path/to/themes` to override.
- **Preview and approval:** shows each theme as _will be added_, _already installed_ or _kept (your own file)_. Nothing is written until you press **Install themes**; **Discard** drops it.
- **Safety:** only missing files are created (exclusive create). A file you edited or created with the same name is never replaced; reinstalling an unchanged pack is a no-op. Nothing outside the chosen folder is touched.
- **Choosing a theme:** SyPi watches its themes folder; `/themes` installs into it (the folder SyPi resolved, including a custom "User themes folder") and the new themes appear in Settings > Appearance (or set `theme.id`) without a restart. To remove a theme, delete its file.

## Authority

The manifest requests only `presentation.publish`. SyPi's host protocol has no file-write effect, so the package writes the previewed theme files itself, after a button press. SyPi does not sandbox arbitrary Node process code; this package writes only `<id>.json` files for its eight themes in the one previewed folder.
