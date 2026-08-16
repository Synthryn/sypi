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

The `sytui.core:0.1` boundary has seven closed JSON Schema 2020-12 documents
and explicit entrypoints for scene, semantic, cell, terminal, capability,
accessibility, extension, scenario, trace, and benchmark records. Every object
schema denies additional properties. Abstract 64-bit values use bounded
canonical decimal strings.

`canonicalizeContractJson` rejects duplicate keys and malformed Unicode while
parsing. `canonicalizeContractValue` rejects non-JSON values, cycles, unsafe
numeric projections, schema violations, graph cycles, and invalid references.
Both validate the complete candidate before producing RFC 8785 bytes or a
SHA-256 hash. Rejected candidates are never mutated.

The structural schema catalog and canonical vectors are separate immutable
artifacts under `spec/sytui`. They preserve the accepted P0-02 manifest and
trusted-ledger digest rather than rewriting an accepted identity. This package
does not infer a contract revision from a package version, adapter, profile, or
observed terminal capability.
