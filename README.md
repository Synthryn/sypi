# sypi

sypi is a standalone terminal coding agent. Its core includes profiles and
permissions, and keeps credentials, sessions, and optional-package selections
in product state rather than in your repository.

Release artifacts contain the standalone core only. Optional packages are
installed separately through the extension management surface; they are not
bundled into the binary, npm package, Homebrew formula, or installers.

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

Use `/profile` to select a working setup and `/permissions` to review the
authority posture before starting work.

## Documentation

The [documentation site](site/docs/index.md) covers installation, profiles,
permissions, optional packages, and everyday usage. Contributor notes live in
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

This project is licensed under MIT. See [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for applicable attribution.
