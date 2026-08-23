# @sytui/spec

Owns the versioned, framework-neutral SyTUI contract. Schemas, canonical values,
revision rules, and conformance vectors belong here. It must stay offline,
native-free, terminal-free, framework-free, and independent of SyPi.

The package exports exact `major.minor` revision identities, immutable manifest
verification against a trusted revision ledger, canonical identity-record
digests, independent compatibility axes, and typed negotiation outcomes.
Unknown critical features refuse with a stable code and remedy; unavailable
optional features remain explicit. Stale capability observations become typed
unknown evidence tied to their route generation.

The `sytui.core:0.6` boundary has seven closed JSON Schema 2020-12 documents
and explicit entrypoints for scene, semantic, cell, terminal, capability,
accessibility, extension, scenario, trace, and benchmark records. Every object
schema denies additional properties. Abstract 64-bit values use bounded
canonical decimal strings.

`canonicalizeContractJson` rejects duplicate keys and malformed Unicode while
parsing. `canonicalizeContractValue` rejects non-JSON values, cycles, unsafe
numeric projections, schema violations, graph cycles, and invalid references.
Both validate the complete candidate before producing RFC 8785 bytes or a
SHA-256 hash. Rejected candidates are never mutated.

The structural schema catalog and canonical vectors are immutable artifacts
under `spec/sytui`. Revision `0.6` adds explicit admitted overlay anchors while
preserving generic semantic relationships and the complete public semantic-role
vocabulary while the events and accessibility documents advance to `0.4`; the
exact `0.1`, `0.2`, `0.3`, and `0.4` manifests and all trusted-ledger entries
remain available for audit
and refusal checks. This package does not infer a contract revision from a
package version, adapter, profile, or observed terminal capability.

## Public entrypoint

Consumers import the framework-neutral contract from `@sytui/spec`:

```ts
import { getContractSchemaDocument, SYTUI_CORE_REVISION } from "@sytui/spec";

const sceneSchema = getContractSchemaDocument("SceneSnapshot");
console.log(SYTUI_CORE_REVISION, sceneSchema.$schema);
```

The package is currently private while extraction is prepared, but its packed
surface is already self-contained. Build it, create a temporary consumer, and
install the generated tarball without a registry or network dependency:

```sh
npm --prefix packages/sytui-spec run build
tmpdir=$(mktemp -d)
tarball=$(cd packages/sytui-spec && npm_config_cache="$tmpdir/cache" npm pack --json --pack-destination "$tmpdir" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s)[0].filename))')
npm_config_cache="$tmpdir/cache" npm install --offline --ignore-scripts --no-audit --no-fund \
  --prefix "$tmpdir/consumer" "$tmpdir/$tarball"
(cd "$tmpdir/consumer" && node --input-type=module -e \
  'import { SYTUI_CORE_REVISION } from "@sytui/spec"; console.log(SYTUI_CORE_REVISION)')
rm -rf "$tmpdir"
```

The package test runs the same packed-consumer proof with an isolated npm
cache. It verifies that the exported revision and schema document resolve from
the tarball rather than the repository workspace.

`npm run pack:check` runs the same proof for this package's clean consumer and
also checks that its archive contains compiled `dist` files without source
paths.
