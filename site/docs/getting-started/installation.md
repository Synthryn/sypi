# Installation

sypi currently runs from a source checkout. You need a current Node.js release,
git, and npm. Optional integrations may name additional requirements when you
choose to install them; they are not required for core use.

## Release contents

A published release is standalone sypi core. It includes core behavior,
profiles, and permissions. Optional packages are installed separately through
the extension management surface and are not bundled into the binary, npm
package, Homebrew formula, or installers. See [Extensions](../reference/extensions.md)
before installing an optional package.

This page documents source-checkout installation until a tagged release
provides its canonical artifact and package URLs.

## Build from source

```bash
git clone https://github.com/jardo5/sypi.git
cd sypi
npm ci
npm start -- --version
```

Start a session from the project you want to work on:

```bash
npm start
```

From a source checkout, `npm start` builds the packages and loads the shipped
extensions package. Pass CLI arguments after `--` when needed.

The source checkout is a development installation. Rebuild after changing the
checkout before starting a new session.

## First run

On first use, sypi creates product state under `~/.sypi/`, or under the path in
`SYPI_CODING_AGENT_DIR`. It creates only missing defaults and does not overwrite
files you have changed. Profiles, permissions, credentials, sessions, and
optional-package selections stay there rather than in your repository.

See [Profiles](../concepts/profiles.md) for selecting a working setup and
[Permissions](../concepts/permissions.md) before granting a model tool access.

## Updating a checkout

```bash
git pull
npm ci
npm run build:packages
```

Review changes before updating a checkout that contains local work. Updating
code does not edit your sypi state.

## Remove a source build

Delete the checkout when you no longer need the executable. Product state is
separate; keep it to preserve profiles and sessions, or remove it only when you
intend to discard that data.
