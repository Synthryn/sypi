# Install SyPi

SyPi publishes tagged releases with five platform binaries, npm packages, and a Homebrew formula in
this repository. A release binary, Homebrew, or a source checkout can provide the installation.

```bash
git clone https://github.com/Synthryn/sypi.git
cd sypi
npm ci
npm run build
npm start -- --version
```

The last line is the version:

```
0.4.0
```

## What you need before you install

| Requirement | Version            | Why                                                          |
| ----------- | ------------------ | ------------------------------------------------------------ |
| Node.js     | 22.19.0 or newer   | Every package in the checkout declares `"node": ">=22.19.0"` |
| git         | any                | To clone the repository and to update it later               |
| npm         | ships with Node.js | `npm ci` installs the locked dependencies                    |

The release workflow builds on Node.js 26. Anything from 22.19.0 up satisfies the declared engine.

Optional extensions name their own requirements when you install them. Core behaviour needs nothing beyond the three rows above.

## Build from source

Clone the repository and install its locked dependencies:

```bash
git clone https://github.com/Synthryn/sypi.git
cd sypi
npm ci
npm run build
```

`npm ci` needs network access. It installs from `package-lock.json` and does not update it.

Build, then start a session from the checkout:

```bash
npm start
```

`npm run build` prepares the workspace. `npm start` launches the already-built
`packages/coding-agent/dist/cli.js`. The core extensions are compiled into the
product. No additional extension install is required.

Pass arguments to SyPi after `--`:

```bash
npm start -- --model openai/gpt-5.5
```

A source checkout does not put `sypi` on your `PATH`. To work in another project, build once and then run the built entry point from that project:

```bash
npm run build
cd ~/code/my-project
node ~/code/sypi/packages/coding-agent/dist/cli.js
```

## Check the install worked

Ask for the version:

```bash
npm start -- --version
```

```
0.4.0
```

Ask for the command list:

```bash
npm start -- --help
```

```
sypi - AI coding agent with read, bash, edit, write tools

Usage:
  sypi [options] [@files...] [messages...]

Commands:
  run          Run a coding task
  setup        Set up sypi
  models       Find a model
  auth         Manage sign-ins
  session      Manage sessions
  config       Change settings
  presentation Choose terminal presentation
  resource     Manage add-ons
  mcp-serve    Serve sypi via stdio MCP
```

The help text continues with every flag, every provider environment variable, and the seven built-in tool names.

## What the first start writes to disk

The first start creates the state directory at `~/.sypi/`. Set `SYPI_CODING_AGENT_DIR` to put it somewhere else.

A clean first start seeds four profiles and records which one is active:

```
~/.sypi/
~/.sypi/profiles/cautious.json
~/.sypi/profiles/focused.json
~/.sypi/profiles/locked.json
~/.sypi/profiles/trusted.json
~/.sypi/state.json
```

Completing setup adds `~/.sypi/settings.json`. Later work adds profile-owned
directories as it needs them, including `profiles/<name>/permissions/`,
`profiles/<name>/sessions/`, and the active profile's `auth.json` and
`models.json` when you connect a provider.

Nothing is written into the repository. SyPi reads a repository's own `.sypi/`
directory only when it exists and the project is trusted.

## Install a release

The release pipeline ships the npm packages (`@synthryn/sypi-coding-agent` and its siblings), the
binaries the installers fetch, and the Homebrew formula. Nightly builds from `dev` already publish
tagged prerelease binaries and npm prereleases; the first stable release cuts the same artifacts
without the prerelease marker.

Run the shell installer:

```bash
curl -fsSL https://synthryn.com/sypi/install | sh
```

It fetches the latest release binary for the platform, verifies it, and writes
one file. `SYPI_VERSION` installs one specific tag instead of the newest. This
is the installation path for a nightly beta. Until the first stable release
exists, a plain install has nothing stable to fetch. Set `SYPI_VERSION` to a
nightly tag, or install from a checkout.

### What the release installers do

`install.sh` and `install.ps1` write exactly one file and touch nothing else. They edit no shell profile and ask for no privilege.

| Behaviour               | `install.sh`                                             | `install.ps1`                           |
| ----------------------- | -------------------------------------------------------- | --------------------------------------- |
| Default destination     | `$HOME/.local/bin/sypi`                                  | `%LOCALAPPDATA%\Programs\sypi\sypi.exe` |
| Destination override    | `SYPI_INSTALL_DIR`                                       | `-InstallDir` or `SYPI_INSTALL_DIR`     |
| Version override        | `SYPI_VERSION`                                           | `-Version` or `SYPI_VERSION`            |
| Release source override | `SYPI_RELEASE_BASE`                                      | `-ReleaseBase` or `SYPI_RELEASE_BASE`   |
| Supported targets       | `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64` | `win32-x64`                             |

Both download `checksums.txt` with the binary, refuse to install bytes whose SHA-256 digest does not match, run the staged binary, and compare its reported version against the release tag. Only after all four checks pass do they replace the previous install. A failure at any step leaves the previous install exactly as it was.

To install the stable release with Homebrew, tap this repository with its explicit Git URL, then install
the fully qualified formula:

```bash
brew tap Synthryn/sypi https://github.com/Synthryn/sypi.git
brew install Synthryn/sypi/sypi
```

The formula lives at `Formula/sypi.rb` in this repository. The release workflow renders it from the
release checksums and commits it after the matching GitHub Release assets are published.

## If `npm ci` fails

Check that `node --version` reports 22.19.0 or newer. Older versions do not satisfy the declared engine.

Check that you have network access to the npm registry. `npm ci` downloads every locked dependency.

## If the release installer reports a checksum failure

Do not run the downloaded file. The installer already deleted it and left any previous install untouched. Report the release.

## If `sypi` is not found after a release install

The installer prints the reason when the destination is not on your `PATH`:

```
install: /Users/you/.local/bin is not on PATH - add it to your shell profile to run sypi by name
```

Add that directory to your shell profile, then open a new shell.

## Next

- [Run your first session](first-session.md): what setup asks, what to type first, and how to stop a turn
- [Connect a model provider](connect-a-model.md): sign in so the agent can answer
- [Update or remove SyPi](update-and-remove.md): pull a newer checkout without losing profiles
