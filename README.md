# SyPi

SyPi is a standalone terminal coding agent. It reads and edits files in the
directory you start it from, runs shell commands you approve, and sends the
work to a model provider you sign in to.

SyPi is for developers who want to see what the agent may do. The approval
policy is a file you can read and edit. Credentials, sessions, profiles, and
installed extensions live under `~/.sypi`. SyPi writes nothing into your
repository.

## Releasing

`master` is production and releases come from master; `dev` is the nightly
branch where work lands first. A release is one bump and one dispatch:

1. `npm run bump:version -- 0.5.0` — bumps the root manifest, every published
   package, the spec set and the lockfile, and tags `v0.5.0` at HEAD.
2. `git push origin master --follow-tags`, wait for the green `CI` run on
   master, and copy its run URL.
3. Dispatch the `Release` workflow from master with that run URL as
   `ci_receipt`. It rebuilds and re-checks the release commit, drafts the
   GitHub release with the five binaries, publishes every package to npm,
   verifies the registry, and updates the Homebrew tap — as one unit, none
   of it optional. Publish the draft once the notes and asset list look right.

Every push to `dev` builds a dated beta prerelease
(`v0.6.0-beta.YYYYMMDD.<sha8>`, next minor off the dev manifest). Prereleases
are excluded from the stable installer and the update check, so a nightly can
never be picked up as a release; run one deliberately with
`SYPI_VERSION=<tag> ./install.sh`.

## Install from source

You need Node.js 22.19.0 or later, git, and a network connection for `npm ci`.

```bash
git clone https://github.com/Synthryn/sypi.git
cd sypi
npm ci
npm start
```

`npm start` builds the packages, then starts the agent with the core extensions
loaded. Pass CLI arguments after `--`:

```console
$ npm start -- --version
build-packages: all packages built or fresh
0.4.0
```

The first build compiles every package. Later starts reuse the cache and print
`cached:` for each package they skip.

## Sign in to a provider

A new checkout has no credentials and no model:

```console
$ npm start -- --list-models
No models available. Use /login to log into a provider via OAuth or API key, then use /model to select a model.
```

Start a session with `npm start`, then run `/login` and choose a provider. SyPi
writes the credential to `~/.sypi/auth.json` with `0600` permissions. Run
`/model` to choose a model, and `/profile` to choose a working profile.

Run `npm start -- --help` for the full flag list.

## Who decides what the agent may run

Every tool call the model asks for passes an approval policy before it
executes. The policy comes from the active profile. SyPi seeds two rulesets:

- `personal`, the default, allows tool calls without a prompt.
- `work` denies the git commands that rewrite a tree or a history, denies the
  database CLIs, and allows the rest.

Above both sits a safety floor that no ruleset can lower. It rejects `rm -rf`
on risky paths, `git push --force`, `git reset --hard`, history rewrites,
recursive `chmod` and `chown`, disk wipes, and `curl ... | sh`. The floor reads
the exact command that is about to run, after every hook has rewritten it, so a
wrapper cannot smuggle a denied command past it.

Run `/settings` and open Permissions to see the policy in force.

## Install extensions from the catalog

Core capability is compiled into the product and needs no installation.
Everything optional is an extension. The catalog lists each extension with its
summary, its declared requirements, and a verified source.

```
/extensions install <name>       # resolve a short name through the catalog
/extensions install <source>     # take a source spec verbatim (npm:, git:, https://, a path)
/extensions remove <name>        # remove an installed extension
```

Bare `/extensions` opens the picker board. An install records the source in
`~/.sypi/settings.json`, never in your repository, and takes effect after the
session reloads.

An extension runs with your user privileges. Read its declared account,
credential, and tool requirements before you install it. The picker shows them
beside the install confirmation.

## Documentation

- [Documentation site](site/docs/index.md) — installing, profiles,
  permissions, and everyday use.
- [Extension catalog](site/docs/reference/extension-catalog.md) — what each
  extension does and what it costs a session.
- [CONTRIBUTING.md](CONTRIBUTING.md) — build it, test it, and send a change.
- [spec/](spec/README.md) — the contracts an extension author or a script can
  depend on.

## License

SyPi is MIT licensed. See [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for the attribution this
distribution carries.
