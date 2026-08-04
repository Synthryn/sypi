# {{name}}

A minimal sypi extension scaffolded from the official template: one slash
command (`/{{command}}`) and one model-facing tool (`{{command}}_greet`).

## Structure

| File           | Purpose                                                          |
| -------------- | ---------------------------------------------------------------- |
| `index.ts`     | Entry module — default-exports `(pi: ExtensionAPI) => void`      |
| `test.ts`      | Hermetic harness test for the command and the tool               |
| `package.json` | Declares the `sypi` manifest: `extensionApi` range + entry list  |
| `README.md`    | This file — keep it a short description of what the package adds |

## Declared contract

- Entry: `sypi.extensions` lists `index.ts`, relative to this package.
- Compatibility: `sypi.extensionApi` is `>=0.2 <0.3`. The running build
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

See the [authoring guide](https://jardo5.github.io/sypi/reference/authoring-extensions/)
and the [extension API specification](https://github.com/jardo5/sypi/blob/master/spec/extension-api.md)
for the normative contract.
