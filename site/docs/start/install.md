# Install SyPi

Build SyPi from a source checkout and start it. There is no published release, so a source checkout is the only install path that works today.

```bash
git clone https://github.com/Synthryn/sypi.git
cd sypi
npm ci
npm start -- --version
```

`npm` prints its own build lines first. The last line is the version:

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
```

`npm ci` needs network access. It installs from `package-lock.json` and does not update it.

Start a session from the checkout:

```bash
npm start
```

`npm start` runs `npm run build:packages`, then launches `packages/coding-agent/dist/cli.js`. The core extensions are compiled into the product, so nothing else needs installing.

Pass arguments to SyPi after `--`:

```bash
npm start -- --model openai/gpt-5.5
```

A source checkout does not put `sypi` on your `PATH`. To work in another project, build once and then run the built entry point from that project:

```bash
npm run build:packages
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
sypi - AI coding assistant with read, bash, edit, write tools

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
  server       Manage background sessions
  mcp-serve    Serve sypi via stdio MCP
```

The help text continues with every flag, every provider environment variable, and the seven built-in tool names.

## What the first start writes to disk

The first start creates the state directory at `~/.sypi/`. Set `SYPI_CODING_AGENT_DIR` to put it somewhere else.

A clean first start seeds four profiles and records which one is active:

```
~/.sypi/
~/.sypi/credentials.sqlite
~/.sypi/profiles/economy.json
~/.sypi/profiles/frontier.json
~/.sypi/profiles/personal.json
~/.sypi/profiles/work.json
~/.sypi/state.json
```

Completing setup adds `~/.sypi/settings.json`. Later work adds directories as it needs them, including `permissions/`, `sessions/`, `checkpoints/`, `subagents/`, `ext/`, and `scratch/`.

Nothing is written into your repository. SyPi reads a repository's own `.sypi/` directory only when you create one and trust the project.

## Why there is no npm, Homebrew, or installer path

The repository carries `install.sh`, `install.ps1`, a Homebrew formula renderer, and an npm publish job. All four need a published release, and no release is published.

Run the shell installer from the checkout today and it stops before it writes anything:

```bash
sh ./install.sh
```

```
curl: (56) The requested URL returned error: 404
install: no published release was found - set SYPI_VERSION to install a specific tag
```

The npm packages are named `@synthryn/sypi-coding-agent` and its siblings. The publish job is opt-in on the release workflow and has not run.

### What the release installers do, once a release exists

`install.sh` and `install.ps1` write exactly one file and touch nothing else. They edit no shell profile and ask for no privilege.

| Behaviour               | `install.sh`                                             | `install.ps1`                           |
| ----------------------- | -------------------------------------------------------- | --------------------------------------- |
| Default destination     | `$HOME/.local/bin/sypi`                                  | `%LOCALAPPDATA%\Programs\sypi\sypi.exe` |
| Destination override    | `SYPI_INSTALL_DIR`                                       | `-InstallDir` or `SYPI_INSTALL_DIR`     |
| Version override        | `SYPI_VERSION`                                           | `-Version` or `SYPI_VERSION`            |
| Release source override | `SYPI_RELEASE_BASE`                                      | `-ReleaseBase` or `SYPI_RELEASE_BASE`   |
| Supported targets       | `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64` | `win32-x64`                             |

Both download `checksums.txt` with the binary, refuse to install bytes whose SHA-256 digest does not match, run the staged binary, and compare its reported version against the release tag. Only after all four checks pass do they replace the previous install. A failure at any step leaves the previous install exactly as it was.

The Homebrew path is a tap repository named `homebrew-sypi` under the same owner. The release workflow renders `Formula/sypi.rb` from the release checksums and pushes it only when the owner enables that step. The tap is not published.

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

- [Run your first session](first-session.md) — what setup asks, what to type first, and how to stop a turn
- [Connect a model provider](connect-a-model.md) — sign in so the agent can answer
- [Update or remove SyPi](update-and-remove.md) — pull a newer checkout without losing your profiles
