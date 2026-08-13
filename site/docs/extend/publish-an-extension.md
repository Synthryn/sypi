# Publish an extension

## Publish to npm

The package is an ordinary npm package:

```bash
npm publish
```

The host resolves the peer dependencies at install time. Never bundle them into the package. The template pins the host packages:

```json
"peerDependencies": {
  "@synthryn/sypi-coding-agent": "0.4.0",
  "@synthryn/sypi-tui": "0.4.0",
  "typebox": "^1"
}
```

## Publish without npm

npm is not the only channel, and no npm account is needed. Host the package directory in any git repository, and a user installs it directly from the source:

In Settings > Extensions, select the Git source
`git:github.com/you/sypi-tally@v0.1.0`.

The git source is taken as written; a ref after `@` pins the checkout. A user can also clone the repository and run the package's `install.sh` from the package directory to install that copy through the host (`./install.sh <source>` overrides the source).

## Choose the files

The `files` array decides what ships. The template ships the source:

```json
"files": ["index.ts", "README.md", "THIRD-PARTY-NOTICES"]
```

Ship the source, the README, and any notices. A compiled package ships its `.js` instead of the `.ts`. The shipped `sypi-ext` package ships both, with `main` pointing at `./index.js`. The entry list in `sypi.extensions` must name files that ship, and `main` must name an entry that exists.

## Install from a source

A user installs the published package from either source form:

In Settings > Extensions, select either `npm:sypi-tally@0.1.0` or
`git:github.com/you/sypi-tally@v0.1.0`.

An npm spec is taken as written; an exact version pins the install. A git source takes an optional ref after `@`. The install surface, the consent step, and the recorded state are in [Install an extension](install-an-extension.md).

## Pin the versions

Publish in lockstep with the peer pins you declare. The template pins `0.4.0` for the host packages and declares the API range `>=0.3 <0.4`. A package whose declared range excludes the running build is refused before it loads. Widen the range only when you have run on the newer contract. A user cannot load a package against an API it never ran on, so keep the declaration honest.

## License and attribution

Ship an MIT license file. The template's `LICENSE` carries the project's own MIT grant and the inherited upstream notice as separate sections.

When the package includes upstream code, ship a `THIRD-PARTY-NOTICES` file. The template's file shows the pattern: the notice is reproduced verbatim from the corresponding section of `LICENSE`, it is credited as a separate grant from the project's own MIT license, and it is never merged into it. An included notice is a condition of distributing the work it credits.

## Avoid name collisions

The extension name and its command must not collide with a built-in. A duplicate command name dispatches under a suffixed name such as `tally:2`, and a duplicate tool name loses to the first registration. Check the [Extension catalog](../reference/extension-catalog.md) and the [Slash commands](../reference/slash-commands.md) list before you choose a name.

## Next

- [Create an extension](create-an-extension.md) — the guided end-to-end path
- [Test an extension](test-an-extension.md) — the dev loop, the harness, and install-and-verify
- [Install an extension](install-an-extension.md) — the board, the source forms, and what an install records
- [Extension catalog](../reference/extension-catalog.md) — every extension, what it does, and whether it is core
