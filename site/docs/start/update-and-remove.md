# Update or remove SyPi

Pull a newer checkout, pin an older one, or remove SyPi without losing your profiles.

Update a source checkout:

```bash
cd ~/code/sypi
git pull
npm ci
npm run build:packages
```

Check the version you now have:

```bash
npm start -- --version
```

```
0.4.0
```

## Why each step is there

`git pull` brings the new code. `npm ci` reinstalls from the updated `package-lock.json`, so a changed dependency is picked up. `npm run build:packages` rebuilds `packages/coding-agent/dist/`, which is what `npm start` runs.

`npm start` runs the build itself, so `npm start` after `npm ci` is enough. Run the build on its own when you start SyPi from another project directory.

Read the incoming changes before you pull a checkout that holds your own work:

```bash
git fetch
git log --oneline HEAD..@{u}
```

## Pin a commit

Build a specific commit instead of the branch tip:

```bash
git checkout <commit>
npm ci
npm run build:packages
```

Go back to the branch when you are done:

```bash
git checkout master
npm ci
npm run build:packages
```

Release tags live on GitHub and are not fetched by a plain clone. `git fetch --tags` brings them in, `git tag -l` then lists them, and `git checkout v0.4.0` pins one.

## What updating does to your data

Your profiles, profile-owned sessions, credentials, permission rulesets, and extension selections live in the state directory at `~/.sypi/`. The checkout holds code. Updating one does not delete the other.

The first start after an update can still change files under `~/.sypi/`:

| Action    | What it does                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------- |
| Seeding   | Writes a bundled default only when the file is absent, and sets an active selection only when it is unset |
| Migration | Rewrites an artifact whose recorded on-disk version is older than the code expects                        |

Seeding never overwrites a file you changed. A seeded file whose bytes no longer match a known seed is treated as your edit and left alone.

Back up the whole state directory before a large jump:

```bash
cp -R ~/.sypi ~/.sypi.backup
```

## Update a binary install

Installers fetch release binaries — nightly prereleases today, stable once cut — and running the installer again replaces the single file it wrote. `install.sh` documents its own invocation as:

```
curl -fsSL https://synthryn.com/sypi/install | sh
```

The installer downloads the binary and `checksums.txt`, verifies the SHA-256 digest, runs the staged binary, and compares its reported version against the release tag. It replaces the previous install only after all four checks pass. A failure at any step leaves the previous install in place.

`SYPI_VERSION` installs one specific tag instead of the newest. On Windows, `install.ps1` takes `-Version` for the same purpose.

## Remove SyPi

Delete the checkout:

```bash
rm -rf ~/code/sypi
```

That removes the executable and every dependency it installed. Nothing is left on `PATH`, because a source checkout never puts anything there.

Delete a binary install by deleting the one file the installer wrote:

| Platform     | File                                    |
| ------------ | --------------------------------------- |
| macOS, Linux | `~/.local/bin/sypi`                     |
| Windows      | `%LOCALAPPDATA%\Programs\sypi\sypi.exe` |

The installers edit no shell profile and register nothing, so no other cleanup is needed.

## Remove your data too

Removing SyPi leaves the state directory untouched. Delete it when you want the data gone:

```bash
rm -rf ~/.sypi
```

That deletes your profiles, profile-owned permission rulesets, saved sessions, checkpoints, subagent roster, and stored credentials. There is no undo.

Delete the credentials and keep everything else:

```bash
rm ~/.sypi/profiles/trusted/auth.json ~/.sypi/profiles/trusted/models.json
```

If you moved the state directory with `SYPI_CODING_AGENT_DIR`, delete that path instead of `~/.sypi`.

A project you worked in keeps its own `.sypi/` directory if you created one. Delete it from the repository yourself.

## If the build fails after an update

Run `npm ci` again. A `git pull` that changed `package-lock.json` needs a matching install before the build will work.

Check `node --version`. An update can raise the required Node.js version, which is declared as `"node": ">=22.19.0"` in every package.

## If SyPi reports a malformed file after an update

A malformed file under `~/.sypi/` is skipped and reported as a startup diagnostic rather than failing the session. Repair the file, or delete it and let seeding write the default back.

## Next

- [Install SyPi](install.md) — the requirements and the first build
- [Where SyPi keeps your files](../configure/where-sypi-keeps-your-files.md) — what every path under `~/.sypi/` holds
- [SyPi will not start](../fix/sypi-will-not-start.md) — bad Node version, native modules, malformed state
