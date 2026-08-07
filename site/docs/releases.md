# Release notes

SyPi publishes tagged releases. The repository carries the `v0.4.0` stable tag, and every push to
`dev` builds a dated beta prerelease (`v0.5.0-beta.YYYYMMDD.<sha8>`, the next minor off the dev
manifest).

A release ships five platform binaries with a `checksums.txt` file and publishes every package to npm
under the `@synthryn` scope; the Homebrew formula renders in the same pipeline. Nightly builds already
publish the tagged prerelease binaries and npm prereleases; the first stable release cuts the same
artifacts without the prerelease marker. Prereleases are excluded from the stable
installer and the update check, so a nightly is never picked up as a release; install one
deliberately with `SYPI_VERSION=<tag> ./install.sh`.

The GitHub release page for a tagged build carries its binaries, their checksums, and the platforms
they cover. Anything you have to change when you update appears here. `/changelog` in a session opens
this page.

Changelog entries inside inherited package sources describe upstream work. They are not SyPi release
records.

## Next

- [Install SyPi](start/install.md) — install a release binary, or build the current checkout
- [Update or remove SyPi](start/update-and-remove.md) — pull a newer checkout, or pin a commit
