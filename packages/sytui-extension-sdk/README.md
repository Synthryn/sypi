# @sytui/extension-sdk

Owns public extension manifests, capability requests, resource profiles, and
value-only declarative packages. Declarative packages contain bounded themes,
token sets, keymaps, recipes, icon sets, and scene templates. The loader checks
the existing SyTUI extension schema before applying artifact, contract,
platform, profile, capability, license, and resource policies.

Local package sources are accepted only when the caller explicitly enables
development mode. Loading is in-memory and does not grant terminal authority,
execute package code, or expose framework objects.

The legacy package boundary marker remains exported for compatibility:

```ts
export type PackageBoundary = never;
```

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
