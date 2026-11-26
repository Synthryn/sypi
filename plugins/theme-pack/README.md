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

`/themes [folder]` previews, then (on approval) installs the pack into SyPi's user themes folder, the folder SyPi's Appearance editor reads at start-up.

- **Folder:** by default `<SyPi home>/themes`, derived from the default layout (`<home>/state` holds SyPi's state). With a custom state directory or a custom **User themes folder** setting, pass the absolute folder: `/themes /path/to/themes`.
- **Preview and approval:** shows each theme as _will be added_, _already installed_ or _kept (your own file)_. Nothing is written until you press **Install themes**; **Discard** drops it.
- **Safety:** only missing files are created (exclusive create). A file you edited or created with the same name is never replaced; reinstalling an unchanged pack is a no-op. Nothing outside the chosen folder is touched.
- **Choosing a theme:** SyPi reads user themes when it starts. After installing, restart SyPi and pick a theme in Settings > Appearance (or set `theme.id`). To remove a theme, delete its file.

## Authority

The manifest requests only `presentation.publish`. SyPi's host protocol has no file-write effect, so the package writes the previewed theme files itself, after a button press. SyPi does not sandbox arbitrary Node process code; this package writes only `<id>.json` files for its eight themes in the one previewed folder.
