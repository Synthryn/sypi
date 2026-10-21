# Private plugin installation inspection

`packages/runtime/src/plugins/install-plan.ts` reads selected local manifests through
`readPluginManifestImpact`. This runtime-internal inspection is not a public plugin
contract, installer, approval API, or durable receipt. It does not fetch artifacts,
run scripts, activate plugins, or grant permissions.

The immutable preview contains the exact declared dependency closure, counting shared
dependencies once. Its SHA-256 identity covers selected declared metadata, not the
artifact bytes or their trustworthiness. Editing selected metadata changes the
identity; it never authorizes the edited content. Caller-known credentials, including
JSON-escaped forms, are rejected before disclosure or hashing. Callers must supply
known secrets explicitly; inspection does not search ambient credentials.

Installation readiness is always false. Artifact verification, distribution and
external hosts, runtime downloads and transitive dependencies, lifecycle/script
trust, authenticated executable approval, and host authority/activation remain
unqualified. No imported configuration, agent request, or user inspection can turn
this preview into permission to install. A checksum establishes identity, not trust.
