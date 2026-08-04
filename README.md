# sypi

sypi is a standalone terminal coding agent. Its core includes profiles and
permissions, and keeps credentials, sessions, and optional-package selections
in product state rather than in your repository.

Until a tagged release proves its complete artifact composition, install sypi
from a source checkout. There is no documented npm, Homebrew, or installer
path yet. Optional packages remain separate from the core and are managed
through the extension surface.

## Build from source

```bash
git clone https://github.com/jardo5/sypi.git
cd sypi
npm ci
npm start
```

`npm start` builds the packages and launches the source checkout with its
shipped extensions loaded. Pass CLI arguments after `--`, for example
`npm start -- --model provider/model`.

Use `/profile` to select a working setup and review the authority posture in
**Settings → Permissions** before starting work.

## Documentation

The [documentation site](site/docs/index.md) covers installation, profiles,
permissions, optional packages, and everyday usage. Contributor notes live in
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

This project is licensed under MIT. See [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for applicable attribution.
