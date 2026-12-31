# Install and first run

SyPi runs on macOS and Linux and needs Node.js; the installer checks that your version is supported.
On Windows, run it inside WSL2 and follow the Linux steps there. Native Windows is not yet available:
the terminal interface SyPi is built on has no Windows release, so `npm install -g` on Windows itself
does not give you a SyPi that starts. The repository's PowerShell installer (`packaging/install.ps1`)
checks the same things as the shell installer and, until there is a Windows release, stops there
without changing anything.

## Install

With the installer, which installs into a folder of your user account (no `sudo`):

```sh
curl -fsSL https://synthryn.com/sypi/install | sh
```

For the nightly channel:

```sh
curl -fsSL https://synthryn.com/sypi/install | sh -s -- --channel next
```

Or with npm or Homebrew:

```sh
npm install -g @synthryn/sypi
brew install Synthryn/tap/sypi
```

`sypi --version` prints what you installed; `sypi --update` looks for a newer release and shows the
upgrade command. After an upgrade, close the SyPi windows that are still open and start SyPi again: they
go on with the old version until then.

## First run

Open a terminal in your project and run:

```sh
sypi
```

The first run offers an onboarding flow that creates a profile and signs in to a provider
(`/onboarding` runs it again). Later, `/login` signs in to another provider and `/model` picks the
model; see [providers and sign-in](providers.md). To sign in from the shell, use `sypi --login`.

## The basics

- Type a message and press Enter. Shift+Enter inserts a newline.
- Esc stops the running task; Shift+Esc stops it and continues the queue.
- `/` lists commands, `@` mentions a file, `$` mentions a skill and a prompt starting with `!` runs a
  shell command yourself ([the composer](composer.md)).
- Ctrl+K opens the command palette and Ctrl+, the settings page ([keyboard](keyboard.md)).
- Used Claude Code, Codex, Gemini CLI or OpenCode? See [coming from another tool](coming-from-another-tool.md).

SyPi asks before it runs commands. Managed permissions are not an OS sandbox; read
[security](security.md) before you widen them.

## Where things are kept

Settings, sessions and credentials live in `~/.sypi` (set an absolute `SYPI_HOME` to move it).
[Configuration](configuration.md) explains the layers, and
[uninstalling](cli.md#uninstalling) removes everything SyPi stored.
