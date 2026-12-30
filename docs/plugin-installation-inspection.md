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

Each review row discloses its exact origin, version and digest, the `unsigned` label,
and its permission declaration. Process entries are always labelled
`user-full-access`: they run with the user's full access unless
[`plugins.sandbox`](security.md#plugins-in-a-sandbox) confines the package, which this label does not show.
The required `requestedCapabilities` array is the exact requested SyPi permission
set (an empty array explicitly requests none). Alternatively,
`permissionMode: "inherit-profile"` explicitly requests the profile's permissions
and requires an empty capability array. Missing declarations, duplicate capabilities,
and mixed inheritance plus explicit requests are rejected. These are requests, not
grants: effects routed through SyPi remain subject to its permission enforcement.

## Inspection surface

The impact inspection is data the runtime computes from a package's manifest; no client view
is wired to it as a stand-alone installation command. The extension manager's review shows
the origin, digest and permission declaration of the package before installation, and any
surface built on this inspection must change its selection revision when the selected
metadata changes, read only after an explicit user action and fence stale responses.

The view distinguishes user commands from model tools and shows owners, dependencies,
hooks, process entry declarations, runtimes, requested permissions, prompts and model-call
triggers. Profile inheritance is explicitly labelled "inherits profile permissions",
not "none"; unsigned source and user-full-access execution labels remain visible.
The surface remains inspection-only, never installation-ready or authorizing.
It labels declared byte/token subtotals separately from unknown overhead.
Self-reported measurements are downgraded to estimates by the manifest reader; these
are not known-model whole-request marginal measurements. A UI-only declaration can
contribute zero declared always-on bytes/tokens without authorizing a request or
promising that later invocation/history is free.

Repeated declared command/tool names across selected packages produce collision
warnings with owners. Active-registry collision analysis and known-model whole-request
accounting are not implemented by this inspection surface. Their missing qualification
is displayed, not presented as zero cost or a successful registry check. Installation
approval, live plugin activation and lifecycle readiness are not provided.

The separate [private local installation API](plugin-installation.md) now supplies
review-bound approvals, bounded archive staging and transactional graph selection.
It does not change this preview's authority flags or wire the inspection view to an
installation command.
