# Developing extensions

Extensions are independently installable optional packages. Use them for
behavior a person can choose to add; required product behavior belongs in the
owning product package and ships in the binary as core.

This guide explains the public package contract. The normative sources are the
[extension API specification](https://github.com/jardo5/sypi/blob/master/spec/extension-api.md)
and the [extension index specification](https://github.com/jardo5/sypi/blob/master/spec/extension-index.md).
If this guide and a specification differ, the specification wins.

## The extension API

An extension builds against one stable subpath,
`@synthryn/sypi-coding-agent/extension-api`. The barrel is a thin set of module
groups, each owning one part of the host surface:

| Group          | What it gives you                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`      | the range-grammar checkers (`isValidExtensionApiRange`, `satisfiesExtensionApi`)                                                                                              |
| `registration` | the `ExtensionAPI` object, `ExtensionFactory`, `defineTool`, `ToolDefinition` and tool renderers, provider registration, the `pi.exec()` seam, and the loader/runtime records |
| `hooks`        | `ExtensionContext` and `ExtensionCommandContext`, the payload, result, and guard types for every event you can subscribe to with `pi.on(event, handler)`                      |
| `ui`           | `ExtensionUIContext` and the package-owned board, overlay, form, segment, span, and layout helpers (`mountBoard`, `runBoard`, `runForm`, `pickValue`, `Tabs`, ...)            |
| `auth`         | declarative provider auth (`ProviderAuthSpec`, `buildProviderOAuth`, `registerProviderAuth`) plus the RFC 8628 device and RFC 6749 authorization-code flows                   |
| `config`       | defensive per-extension profile-config reads (`readExtConfig`, `coercersFromSchema`) and the name-based gate edits (`gateAllows`, `setGateEntry`)                             |
| `state`        | the product state roots (`productStateDir`, `projectStateDir`, `extensionStateDir`) and atomic JSON-object reads and writes                                                   |
| `security`     | the bounded safe-HTTP contract, write-intent analysis, project write authority, and secret masking                                                                            |
| `sandbox`      | the filesystem-sandbox subsystem: mode and approval config, `decideCommand`, and the seatbelt wrappers                                                                        |
| `cheap-query`  | the static side of the headless cheap-query facility: auth-map reads, credential validity, cheapest-first resolution, and the failure ring                                    |
| `subagents`    | the roster seed lifecycle, the reviewer cross-vendor rule, and agent-definition loading and validation                                                                        |
| `skills`       | host-native skill loading (`loadSkillsFromDir`), skill types, and prompt-block rendering                                                                                      |
| `settings`     | the host `SettingsManager` for global settings toggles                                                                                                                        |
| `misc`         | the remaining surface: hashline tooling, roster inspection, checkpoint, review, report, doctor, usage, session ledger, theme, and context capture                             |
| `ask-user`     | the structured `ask_user` tool: question schema and validation, the overlay adapter, and the model-facing tool definition                                                     |
| `rtk`          | the rtk proxy seam: bypass prefix handling, bash command wrapping, and pluggable bash operations                                                                              |
| `catalog`      | the extension catalog: index document types, layered reads, the v1 migration, integrity verification, and search                                                              |
| `barrel`       | `EXTENSION_API_VERSION`, the running extension-API version                                                                                                                    |

The complete machine-generated export reference is
[docs/extension-api.md](https://github.com/jardo5/sypi/blob/master/docs/extension-api.md);
the table above is a curated overview of the same groups.

The most-used pieces are the `ExtensionAPI` registration object, the event
hook payloads, and the `ctx` context objects passed to handlers. Everything
else is opt-in; a package imports only the groups it needs.

## Start with a package

Create a package with an entry module, a short README, and a test that loads the
entry through a mock extension host. The package, not the product manifest,
declares its entry points and compatibility range.

```text
sypi-tally/
  package.json
  src/index.ts
  README.md
  test.ts
```

Use the public SDK subpath only:

```ts
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

export default function tally(_api: ExtensionAPI): void {
  // Register the package's capabilities through the public extension API.
}
```

### The independence rule

An extension imports its host contract from the
`@synthryn/sypi-coding-agent/extension-api` subpath and may import other
documented package subpaths explicitly designated as extension capabilities.
It never imports a sibling extension, the repository-root `core/` tree, a deep
package path, or an unexported product module. Moving an internal file in a
patch must not break an independently installed optional package. Host
libraries are resolved from peer dependencies and aliased to the host install;
an extension never bundles them.

A package that needs a capability not present in the public SDK must wait for
that capability to be documented and exported; copying product behavior into
the package creates an incompatible private dependency.

## Declare compatibility

The `sypi` object in the package manifest owns extension metadata. It declares
the extension API range and package-relative entry modules.

```json
{
  "name": "@example/sypi-tally",
  "version": "0.4.0",
  "type": "module",
  "main": "./index.ts",
  "files": ["README.md", "index.ts"],
  "peerDependencies": {
    "@synthryn/sypi-coding-agent": "0.4.0"
  },
  "sypi": {
    "extensionApi": ">=0.3 <0.4",
    "extensions": ["./index.ts"]
  }
}
```

`extensionApi` is a space-separated set of `major.minor` comparators. The
running extension API must satisfy every comparator. While the API is
provisional, SyPi-owned packages declare a bounded same-family range,
`>=0.3 <0.4`; the upper bound refuses the next minor line because a `0.x`
minor revision may break the contract.

The loader reads the nearest owning package manifest. A missing, malformed, or
incompatible declaration is refused before the module is imported, with a
diagnostic that states the remedy:

```
<name> needs extension api <range> but this build is <version> - update the extension, or run a build in its range
<name> does not declare sypi.extensionApi - update the extension package for this build
<name> has an invalid sypi.extensionApi declaration - set a supported major.minor range
```

There is no fallback to a parent workspace or product manifest, and no guessing
what a declaration meant: refusing to load is deliberate, because an extension
built against an API it was not checked against fails later, deeper, and less
legibly than it fails at load.

### Peer dependencies

Host libraries resolve from peer dependencies and are aliased to the host
install. An extension package pins its host peers exactly, in lockstep with the
product version it was built against:

```json
"peerDependencies": {
  "@synthryn/sypi-coding-agent": "0.4.0",
  "@synthryn/sypi-tui": "0.4.0",
  "typebox": "^1"
}
```

`@synthryn/sypi-coding-agent` is the required peer; `@synthryn/sypi-tui` and
`typebox` are additional peers only when the package uses those surfaces.

## A minimal extension

`sypi-sandbox` is the smallest clean port and shows the whole shape. Its
manifest:

```json
{
  "name": "@synthryn/sypi-sandbox",
  "version": "0.4.0",
  "description": "Optional kernel filesystem sandbox hook for SyPi (macOS seatbelt)",
  "license": "MIT",
  "files": ["README.md", "index.ts"],
  "type": "module",
  "main": "./index.ts",
  "peerDependencies": {
    "@synthryn/sypi-coding-agent": "0.4.0",
    "@synthryn/sypi-tui": "0.4.0",
    "typebox": "^1"
  },
  "sypi": {
    "extensionApi": ">=0.3 <0.4",
    "extensions": ["index.ts"]
  }
}
```

Its entry default-exports one factory that subscribes to a `tool_call` hook,
importing only the public API surface:

```ts
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import {
  decideCommand,
  readSandboxConfig,
  sandboxSupport,
} from "@synthryn/sypi-coding-agent/extension-api";

export function registerSandbox(pi: ExtensionAPI): void {
  if (!sandboxSupport(process.platform).enforced) return;
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return undefined;
    // Read the profile's sandbox config and hand the command to the host
    // policy, which owns every decision; this file only renders it.
    const decision = decideCommand({
      command: /* event.input.command */ "",
      cwd: ctx.cwd,
      config: readSandboxConfig(ctx.cwd, ctx.isProjectTrusted()).config,
      hasUI: ctx.hasUI,
    });
    if (decision.kind === "pass") return undefined;
    return { block: true, reason: "sandbox refused this command" };
  });
}

export default function sypiSandbox(pi: ExtensionAPI): void {
  registerSandbox(pi);
}
```

All the policy lives in core; the extension owns only what an extension can do:
read the event, mutate `event.input.command`, and talk to the user. State (the
bypass log) lives under `~/.sypi`, never the repo.

## Keep product metadata separate

Only the product package declares its state root. Its `sypi` object is distinct
from an optional package declaration and cannot contain extension entries:

```json
{
  "sypi": {
    "stateDir": ".sypi"
  }
}
```

Use only the documented `sypi` object. Unknown manifest fields are rejected
rather than treated as compatibility aliases.

## Keep package state scoped

Use documented extension context and SDK facilities for session or product
state. Do not write to the repository, infer a state path from the current
directory, or read another package's files. Product state belongs under the
configured sypi state root; project overrides are available only where trust is
explicit.

If an extension needs credentials, an account, an API key, a token, or an
external program, state that in its README and package metadata before a person
installs it. Installation must disclose those requirements and obtain consent
before it writes anything.

## Test the package

Test the entry with a deterministic mock host. Cover the capabilities it
registers, its failure messages, and its state boundaries. A package that
shells out also needs a hermetic command smoke test with injected executable,
environment, and clock boundaries.

Keep the README to one useful paragraph: what the package adds, what external
requirements it has, and how a person can verify it is working. Do not promise
private product APIs or installation behavior outside this contract.

## Publishing and installing

Official packages publish in lockstep under the product version. The roster in
`tooling/release/published-packages.ts` names every package that releases
together, and publish order follows the exact internal dependency edges:
`@synthryn/sypi-tui`, `@synthryn/sypi-ai`, `@synthryn/sypi-agent-core`,
`@synthryn/sypi-storage-sqlite-node`, `@synthryn/sypi-coding-agent`, then the
extension packages, the server, and the theme pack. Each package pins its host
peers exactly so an installed extension resolves against the host build it was
checked against.

An extension reaches users through either install path:

- **The catalog.** A short name resolves through the product index
  (`packages/coding-agent/src/core/catalog/index.json`). An official entry must
  carry an exact npm spec with a sha512 tarball hash, or a git spec with a ref
  and a full commit sha; a both-ends extension-api range; and the matching
  system-tool requirement. Anything else fails closed and the entry is never
  advertised. The index range and the installed manifest range are checked to
  agree.
- **A direct source.** A user installs
  `/extensions install npm:@scope/pkg@1.2.3` or
  `/extensions install git:github.com/user/repo@ref` and the source is taken
  verbatim, with no index lookup. A git source's ref must resolve to the pinned
  commit sha. Remote materialization requires explicit consent before the
  package layer fetches or persists it. This path is not a fallback; it is what
  keeps the index from becoming the only way in.

Installation records the source in product-owned state and never edits the
repository or the product manifest. It takes effect on the next load, where the
manifest range is checked again.

## Versioning

The extension API has its own `major.minor` line. A compatible contract change
advances the minor line; a breaking one advances the major line. A major or
minor bump of the extension API forces a bump of the product's `major.minor`;
the converse does not hold. Package authors should declare the range they test,
update it deliberately, and test each supported line. The running value is
exported as `EXTENSION_API_VERSION` from
`@synthryn/sypi-coding-agent/extension-api`.

For a built-in model provider, see [Authoring providers](authoring-providers.md).
Optional extensions cannot declare provider identities or OAuth flows except
through the documented `extension-api` auth surface.
