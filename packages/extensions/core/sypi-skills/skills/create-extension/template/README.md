# {{name}}

A minimal sypi extension scaffolded from the official template: one slash
command (`/{{command}}`) and one model-facing tool (`{{command}}_greet`).

## Structure

| File           | Purpose                                                          |
| -------------- | ---------------------------------------------------------------- |
| `index.ts`     | Entry module — default-exports `(api: ExtensionAPI) => void`     |
| `test.ts`      | Hermetic harness test for the command and the tool               |
| `package.json` | Declares the `sypi` manifest: `extensionApi` range + entry list  |
| `README.md`    | This file — keep it a short description of what the package adds |

## Declared contract

- Entry: `sypi.extensions` lists `index.ts`, relative to this package.
- Compatibility: `sypi.extensionApi` is `>=0.4 <0.5`. The running build
  refuses the package before import if that range excludes
  `EXTENSION_API_VERSION`.
- Imports: only the public `@synthryn/sypi-coding-agent/extension-api`,
  `@synthryn/sypi-tui`, `typebox`, and node builtins. Never import product
  internals or sibling extensions.

## Develop

```bash
npm install
npx tsx test.ts   # harness test — runs from inside the sypi repo checkout
```

Load it for a dev session:

```bash
sypi --extension ./index.ts
```

## Publish and install

1. `npm publish` — this is a normal npm package. The peer dependencies are
   resolved by the host install, never bundled.
2. Install the published package through the sypi extension-management
   surface; a direct source spec is the simplest path.

## Install without npm

You do not need npm or a registry to ship this extension. Host the package
directory in any git repository. A user installs it directly:

```bash
sypi resource install git:github.com/you/{{name}}@v1 --accept-requirements
```

or from inside a session:

Open Settings > Extensions and select `git:github.com/you/{{name}}@v1`.

The git source form takes an optional ref after `@`; `@v1` pins the checkout.
A user can also clone the repository and run `./install.sh` from the package
directory. The script installs that copy; `./install.sh <source>` overrides
the source. It needs the `sypi` command on PATH; set `SYPI` to a different
command name if yours differs.

An install from a remote source downloads and runs third-party code. Review
the package before you install it.

See the [authoring guide](https://synthryn.com/sypi/reference/authoring-extensions/)
and the [extension API specification](https://github.com/Synthryn/sypi/blob/master/spec/extension-api.md)
for the normative contract.
