# Create an extension

An extension is an npm package that adds tools, slash commands, keybindings, screens, and event handlers to a session. The official template gives you a working package in one command.

Run the scaffold from a checkout of the SyPi repository:

```bash
npm run ext:create -- sypi-tally /tmp/sypi-tally
```

```
ext: created /tmp/sypi-tally
ext:   /tmp/sypi-tally/.gitignore
ext:   /tmp/sypi-tally/LICENSE
ext:   /tmp/sypi-tally/README.md
ext:   /tmp/sypi-tally/THIRD-PARTY-NOTICES
ext:   /tmp/sypi-tally/index.ts
ext:   /tmp/sypi-tally/install.sh
ext:   /tmp/sypi-tally/package.json
ext:   /tmp/sypi-tally/test.ts
ext: next steps
  cd /tmp/sypi-tally
  npm install
  sypi --extension ./index.ts
  publish guide: https://synthryn.com/sypi/reference/authoring-extensions/
```

The template lives at `site/docs/extend/extension-examples/ext-template`. The scaffold copies it and replaces the `{{name}}` and `{{command}}` placeholders.

The first argument is the package name. It must be lowercase and unscoped: letters, digits, hyphens, dots, and underscores, starting with a letter or a digit. The second argument is the target directory. Pass one, so the package does not land inside the checkout.

The slash command name derives from the package name. The scaffold strips a leading `sypi-` and turns every other run of characters into `_`. `sypi-tally` gives the command `tally` and the tool `tally_greet`.

You can also run the create-extension skill from inside a session:

```
/skill:create-extension
```

The sypi-skills extension seeds that skill into `~/.sypi/skills/` on load, so a session can call it with no install step. The skill walks the same scaffold path: it runs `npm run ext:create` when a checkout is available, or creates the template files by hand when there is not. Asking the model for a new extension reaches the same path.

## Copy the template by hand

The script is a copy. Take the template directory and replace the placeholders yourself:

| Placeholder   | Replace with           |
| ------------- | ---------------------- |
| `{{name}}`    | the package name       |
| `{{command}}` | the slash command name |

Every other byte stays the same.

## What the scaffold contains

| File                  | Purpose                                                                       |
| --------------------- | ----------------------------------------------------------------------------- |
| `index.ts`            | the entry module; default-exports the factory function                        |
| `test.ts`             | a hermetic harness test for the command and the tool                          |
| `package.json`        | the npm manifest, the `sypi` block, and the peer dependencies                 |
| `README.md`           | what the package adds and how a person checks it works                        |
| `install.sh`          | a POSIX shell script that installs this package through the host, without npm |
| `LICENSE`             | the MIT license for the package                                               |
| `THIRD-PARTY-NOTICES` | the upstream notices the template carries, kept separate                      |
| `.gitignore`          | ignores `node_modules/`                                                       |

The entry module registers one slash command and one tool. The template's `test.ts` verifies both.

## Permissions

Extension code runs in-process with your own permissions. It can read and write any file you can, run shell commands, and use the network. SyPi does not sandbox it. Read [Extension permissions](extension-permissions.md) before you install or publish anything.

## Load it while you work

```bash
sypi --extension ./index.ts
```

The `--extension` flag (short `-e`) takes a path and can repeat. The extension set resolves at load time, so run `/reload` after an edit.

## Install it locally

Open Settings > Extensions and select the working `./sypi-tally` package. The
installer records the source, enables the name in the active profile, and
reloads for you. The full install surface is in [Install an extension](install-an-extension.md).

### Install without npm

You do not need npm or a registry to install the package. The scaffold ships `install.sh`, a POSIX shell script that installs this package through the host. From the package directory run:

```bash
./install.sh
```

It needs the `sypi` command on PATH; set `SYPI` to a different command name if yours differs. A source argument overrides the directory: `./install.sh <source>`. The git source form works directly too, and takes an optional ref after `@`:

Select the matching Git source in Settings > Extensions, such as
`git:github.com/you/sypi-tally@v1`.

Host the package directory in any git repository and a user installs it that way; see [Publish an extension](publish-an-extension.md) for self-hosting.

## Test it

The scaffold ships a test that runs against a mock host. See [Test an extension](test-an-extension.md) for the dev loop and the harness.

## Next

- [Extension API](extension-api.md) — what third-party code may import, and how versions are checked
- [Extension lifecycle](extension-lifecycle.md) — from load to unload, and what you can register
- [Extension permissions](extension-permissions.md) — what extension code can reach, and what is gated
- [Test an extension](test-an-extension.md) — the dev loop, the harness, and install-and-verify
- [Publish an extension](publish-an-extension.md) — npm publish, version pins, and attribution
- [Write an extension](../build/write-an-extension.md) — the full authoring reference
