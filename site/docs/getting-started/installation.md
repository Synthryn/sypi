# Installation

sypi is one repo — the vendored coding-agent core plus 68 extensions and
the `maple` statusline theme, declared under the `pi` key in
`package.json`. There is no separate host to install first; building the
repo builds the CLI.

## Install a release

Each path installs the same single binary and nothing else. None of them
needs a compiler, a package manager, or `sudo`.

=== "macOS and Linux"

    ```bash
    curl -fsSL https://raw.githubusercontent.com/jardo5/sypi/master/install.sh | sh
    ```

    Lands in `~/.local/bin/sypi`. Set `SYPI_INSTALL_DIR` for somewhere else
    and `SYPI_VERSION` for a specific tag. The script verifies the release
    checksum before it writes anything, and refuses to install bytes that do
    not match.

=== "Windows"

    ```powershell
    irm https://raw.githubusercontent.com/jardo5/sypi/master/install.ps1 | iex
    ```

    Lands in `%LOCALAPPDATA%\Programs\sypi\sypi.exe`.

=== "Homebrew"

    ```bash
    brew install jardo5/sypi/sypi
    ```

=== "npm"

    ```bash
    npm install -g @synthryn/sypi-coding-agent
    ```

    The package installs the `sypi` command. It carries no search binaries —
    `fd` and `ripgrep` are used when they are on `PATH`, and searches fall back
    to an in-process implementation when they are not.

## Install from source

```bash
git clone git:github.com/jardo5/sypi
cd sypi
npm install
npm run build:packages
```

`npm install` pulls every workspace package's dependencies (so the few
extensions with runtime dependencies — `sypi-memory`, `sypi-web`,
`sypi-anthropic-billing` — work) and arms the commit hooks. `npm run
build:packages` builds the vendored core packages (`@synthryn/sypi-*`,
resolved against this repo's own workspace, never a separate install) and
produces the CLI.

## The command

The CLI is `sypi`. Every binary this repo publishes carries that name —
`sypi`, plus `sypi-ai` and `sypi-server` from the two secondary packages —
so nothing here claims a name another project already answers to, and
installing this set alongside the tool it was forked from collides with
nothing. Both can sit on one `PATH`; they are different commands.

## Uninstall

Nothing is scattered. Remove the binary, and remove the state directory if
you want the profiles, permissions and sessions gone too.

=== "install.sh"

    ```bash
    rm ~/.local/bin/sypi
    rm -rf ~/.pi/agent/sypi        # profiles, permissions, saved state
    ```

=== "install.ps1"

    ```powershell
    Remove-Item "$env:LOCALAPPDATA\Programs\sypi\sypi.exe"
    ```

=== "Homebrew"

    ```bash
    brew uninstall sypi
    brew untap jardo5/sypi
    ```

=== "npm"

    ```bash
    npm uninstall -g @synthryn/sypi-coding-agent
    ```

Deleting the binary leaves the state directory alone on every path, so
reinstalling picks up where you left off.

## Release binaries

```bash
npm run vendor:binaries -- --all     # pinned fd and ripgrep, once
npm run build:binaries               # all five targets
npm run build:binaries linux-arm64   # or a subset
```

`vendor:binaries` downloads the search binaries named in
`packages/coding-agent/vendor/manifest.json`, verifies each against its pinned
`sha256`, and unpacks it under `vendor/bin/<platform>-<arch>/`. `build:binaries`
compiles those into each release binary, so an installed release searches
without needing `fd` or `ripgrep` on the machine. Skipping the fetch still
produces a working build — one that searches in-process instead.

Each target lands in `packages/coding-agent/dist/` as
`sypi-<platform>-<arch>` — `darwin-arm64`, `darwin-x64`, `linux-x64`,
`linux-arm64`, and `win32-x64.exe`. They are cross-compiled, so only the one
matching the machine that built them has been run there.

That build leaves `dist/` in release layout — the assets and the `package.json`
each binary reads its version from sit beside them. The repo's own suite reads
that `package.json` as the package root, so run
`npm --prefix packages/coding-agent run clean && npm run build:packages` before
the gate again.

## First run

Nothing is seeded at install time. Seeding happens on the first session,
idempotently, and never overwrites a file you've already edited:

- `sypi-profile` writes the `personal`/`work` profiles plus `state.json`.
- `sypi-permissions` writes the `personal`/`work` permission rulesets.
- `sypi-statusline` installs the `maple` theme.

See [Profiles](../concepts/profiles.md) for what those seeded files control.

## Config sync

Cloning and building ships only code, not your user config. `~/.pi/agent/settings.json`
(model/provider prefs, keybindings, the `packages` entry) and any hand-tuned
profile edits are [chezmoi](https://chezmoi.io)'s job, managed in your own
dotfiles repo. That keeps machine-specific config out of this repo while
every machine's build stays identical.
