# sypi

sypi is a standalone terminal coding agent. Its core includes profiles and
permissions, and keeps credentials, sessions, and optional-package selections
in product state rather than in your repository. Required behavior ships in the
binary: core behavior, including the bundled core extensions, is compiled into
the product and needs no installation.

Until a tagged release proves its complete artifact composition, install sypi
from a source checkout. There is no documented npm, Homebrew, or installer
path yet.

## Install extensions from the catalog

Optional capabilities are extensions. The product catalog lists every
extension with its summary, declared requirements, and verified source; the
core set ships in the binary and the rest install on demand:

```
/extensions install <name>       # resolve a short name through the catalog
/extensions install <source>     # take a source spec verbatim (npm:, git:, https://, a path)
/extensions remove <name>        # remove an installed extension
```

Bare `/extensions` opens the picker board. Installation records the source in
product-owned state, never in the repository, and takes effect on the next
load. Review an extension's declared external account, credential, and tool
requirements before installing it; it runs with your user privileges.

## Build from source

```bash
git clone https://github.com/jardo5/sypi.git
cd sypi
npm ci
npm start
```

`npm start` builds the packages and launches the source checkout with its
bundled core extensions loaded. Pass CLI arguments after `--`, for example
`npm start -- --model provider/model`.

Use `/profile` to select a working setup and review the authority posture in
**Settings > Permissions** before starting work.

## Documentation

The [documentation site](site/docs/index.md) covers installation, profiles,
permissions, the [extension catalog](site/docs/reference/extensions.md), and
[developing extensions](site/docs/reference/authoring-extensions.md).
Contributor notes live in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

This project is licensed under MIT. See [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for applicable attribution.
