# Install an extension

Add a capability SyPi does not ship with, and see what the package can reach on your machine.

Open the Settings workspace and choose **Extensions**. The board opens with the
catalog on the left and a description pane on the right. Move with `↑↓`, type
to search, press `tab` to open the pane, press `q` or `esc` to close.

## Search the board

Typing filters the rows over `name`, `summary`, `category`, and `tags`. The filter runs fully offline against the local catalog — the bundled seed, the global state copy, and any trusted project override, layered in order. No network is involved. `esc` clears the query and returns to the full list.

When nothing matches, the board says `no extensions match <query>`. An empty result is a search miss, never a missing catalog — the catalog always ships with the product.

## Core extensions need no install

SyPi ships 28 extension packages inside the product. They run from your first session. The board marks each one `core - ships in product`, its status reads `installed`, and its action line reads `ships in product - nothing to install`. Pressing `enter` on a core row does nothing.

Twenty-six of the 28 load by default. `editor` and `budget` ship with the rest but stay out of the default set, so `/budget` and the boxed prompt input are not in a default session.

Do not run an install for `mcp`, `skills`, `theme`, `web`, `doctor`, `plan`, `checkpoint`, or any other core name. The [Extension catalog](../reference/extension-catalog.md) lists which names are core.

## What the description pane tells you

The pane names one selected entry:

| Field           | What it says                                          |
| --------------- | ----------------------------------------------------- |
| `status`        | `installed` or `available`                            |
| `core`          | `core - ships in product` or `optional`               |
| `source`        | the exact npm, git, or path source the install writes |
| `summary`       | one line from the catalog                             |
| `category`      | the catalog grouping                                  |
| `context cost`  | tokens the entry's tools add to every request         |
| `extension api` | the API range the package was built against           |
| `tools`         | the tools the package registers                       |
| `requirements`  | declared accounts, keys, and outside programs         |

`context cost` is measured from the live tool registry once a package is installed. Before that the pane shows the catalog listing, marked `(listing)`. An entry with no code on disk shows `—` and the note `not installed - no code to measure`.

## Install by name

When running the checkout with `npm start`, an indexed extension whose package
exists in the current SyPi checkout uses that local package. Choose `local
checkout` in the install pane to test uncommitted extension changes without
publishing or pushing the branch. Run `npm run build` after changing local
extension code; `npm start` launches the last build.

In a checkout, the browse footer also exposes `A install all (debug)`. Confirm
it to queue every available local extension, which is useful when changing
several extension packages together.

Select an available row and press `enter` to choose the install channel:

- `npm install` passes the indexed `npm:` source to the package manager and uses its recorded integrity check. Official packages may return a structured `npm package is not published yet` warning until their release is uploaded.
- `script install` passes the corresponding `git:` source to the same package manager, including the extension directory when the repository is a monorepo.

Both choices persist the source they actually install and reload the extension after success. The board does not open a command screen or ask you to copy instructions.

In Settings > Extensions, select an available row and press `enter`. A short
name resolves through the catalog. SyPi asks you to confirm first, because a
remote source downloads and runs third-party code. The confirm text names the
declared requirements.

The catalog pins every official entry to an exact npm version with a sha512 tarball hash. Packages publish to the registry under the `@synthryn` scope as nightly prereleases and at release; an install by name pulls the pinned tarball from `registry.npmjs.org` and verifies the hash. If the registry does not yet carry a package, install from a source instead (next section).

## Install from a source

Anything that is not a catalog name is taken as a source and passed through unchanged. A Git
source may use `#directory` to select one package inside a monorepo:

| Form        | Example                                      |
| ----------- | -------------------------------------------- |
| npm         | `npm:@scope/pkg@1.2.3`                       |
| git         | `git:github.com/user/repo@v1`                |
| git package | `git:github.com/user/repo@main#packages/ext` |
| https       | `https://github.com/user/repo`               |
| ssh         | `ssh://git@github.com/user/repo`             |
| local path  | `./packages/extensions/optional/sypi-scope`  |

An argument that starts with `.`, is an absolute path, or carries one of those schemes is a source. Everything else is looked up as a name. A Git source may use `#directory` to select one package inside a monorepo.

## Install from the command line

`sypi resource install` does the same job outside a session. It needs `--accept-requirements`, which is your consent that the package runs with your user privileges.

```bash
sypi resource install ./packages/extensions/optional/sypi-scope --accept-requirements
```

```
Installing ./packages/extensions/optional/sypi-scope...
Installed ./packages/extensions/optional/sypi-scope
```

Without `--accept-requirements` the command refuses and exits `1`:

```
Optional install not confirmed. Review the source, then rerun with --accept-requirements.
```

Add `-l` to record the install in the project's `.sypi/settings.json` instead of your own.

Check what is recorded:

```bash
sypi resource list
```

```
User packages:
  ../../../../../../../Users/you/projects/sypi/packages/extensions/optional/sypi-scope
    /Users/you/projects/sypi/packages/extensions/optional/sypi-scope
```

The first line is the source as recorded. A local path is stored relative to `~/.sypi/`. The second line is where it resolves.

With nothing installed the command prints `No packages installed.`

## Where an install is recorded

One source string lands in the `packages` array of `~/.sypi/settings.json`:

```json
{
  "packages": ["npm:@synthryn/sypi-scope@0.5.0"]
}
```

An entry that came from the catalog carries the API range as well:

```json
{
  "packages": [{ "source": "npm:@synthryn/sypi-scope@0.5.0", "extensionApi": ">=0.5 <0.6" }]
}
```

Every other setting in the file survives the write. An unreadable `settings.json` stops the install rather than being rewritten: `ext cannot read the install list - fix settings.json, then retry`.

The install also records the choice in the active profile's `extensions` gate, so a whitelist written before the package existed does not silence it. The receipt says so: `ext installed <source> and enabled <name> in this profile`.

The product's own manifest is never edited. Your chosen extras and the shipped set stay separate.

## When an install takes effect

The extension set resolves at load time. The Settings > Extensions board reloads
for you after a successful install or removal, so the new tools and commands
appear in the same session. After a hand-edited `settings.json`, reload the
session.

## Remove an extension

On the Settings > Extensions board, `enter` on an installed row removes it,
after a confirm step on the same pane.

Removing drops the source from `packages` and forgets the name in the profile gate. It does not write a deny entry, so a later reinstall is not silently disabled.

You cannot remove a core extension this way. The source is not in your install list, so the receipt reads `ext has no <source> installed`. Turn a core extension off through the profile gate instead — see [A command or extension is missing](../fix/an-extension-or-command-is-missing.md).

## What to read before you install

Read the `requirements` field in the pane. It lists the accounts, API keys, tokens, passwords, and outside programs the package declares. `unknown - disclosed at install` means the catalog carries no declaration for that source.

An extension is imported into the SyPi process and runs with your user privileges. The filesystem sandbox wraps `bash` commands, not extension code. Install sources you trust.

## Usage statistics and privacy

The board makes no network calls. Download counts and stars are never fetched from the board — not per row, not per display. When a hosted extension registry exists, statistics arrive with the refreshed catalog document, fetched only on an explicit refresh action, into the global catalog copy ahead of any display. The board shows them only when the profile setting `catalog.showStats` is on (default off), and offline mode blocks the refresh. Today no registry is hosted, so the document carries no statistics and the board shows none.

## If the install fails

Run the command again and read the last line. The receipt names the source and the reason.

**404 from npm.** The registry does not know the name or version:

```
npm error 404 Not Found - GET https://registry.npmjs.org/@synthryn%2fsypi-scope - Not found
Error: npm install @synthryn/sypi-scope@0.5.0 --prefix ~/.sypi/npm --legacy-peer-deps failed with code 1
```

A failed fetch also removes the entry the attempt wrote, so a retry is not treated as an already-installed package. If the entry survives, the receipt says `- <source> is still in the install list, remove it before retrying`.

**The directory declares no API range.**

```
Error: /path/to/pkg does not declare sypi.extensionApi - update the extension package for this build
```

Add `"sypi": { "extensionApi": "<range>", "extensions": ["index.js"] }` to the package's `package.json`.

**The range excludes this build.** This build is extension API `0.5`. An entry outside that range is refused before any module loads: `ext <name> needs extension api <range> but this build is 0.5 - update the index or use a compatible build`.

**The package and the catalog disagree.** A local package whose declared range differs from the catalog entry is refused: `<dir> declares extension api <a> but the index says <b> - update the index or package so they agree`.

**Integrity does not match.** The install deletes what it fetched and refuses: `integrity verification failed for npm:<spec>: installed tarball content <sha> does not match catalog <sha> - refusing install`.

**bun or pnpm is your package manager.** Integrity checking reads npm's `package-lock.json`. A catalog install refuses before any command runs: `integrity verification for npm:<spec> requires npm's package-lock.json and <manager> does not write one - refusing install`.

**The name is not in the catalog.** `ext cannot install <name> - not a known name or source`. Check the spelling against the [Extension catalog](../reference/extension-catalog.md), or give a full source.

**`mysql` is refused.** `ext mysql is not shipped in this build`. The package exists in the source tree but is held out of the catalog.

## Next

- [Create an extension](create-an-extension.md) — scaffold a package and load it while you work.
- [Extension catalog](../reference/extension-catalog.md) — every extension, what it does, and whether it is core.
- [A command or extension is missing](../fix/an-extension-or-command-is-missing.md) — why an installed extension does not run.
- [Check what is broken](../fix/run-the-health-check.md) — the read-only check that names a dangling gate entry.
