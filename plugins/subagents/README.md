# Subagents

Separately installed `@sypi/subagents`; absent from the core artifact and default prompt. It declares `/delegate`, the `delegate-tool` model tool (per-tool consent), and a portable session-panel status view. It has no runtime package dependencies beyond the user-provided Node 22 runtime; SDK code is bundled at build time. Child provider calls, context bytes and token cost depend on the chosen role/task and are not zero or known in advance.

## Build and install

From the repository root, run the canonical `npm run build`. Then in `plugins/subagents`:

```sh
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false
npm run build
npm run pack
```

Review and approve `sypi-subagents-0.1.0.tgz` through SyPi's managed package installation UI. Installation does not grant child authority. Enable/disable/remove uses the ordinary managed package lifecycle; disabling drains existing work before switching, and cancel-and-disable cascades Stop. Session and child receipts are retained; no arbitrary code-unload claim is made.

## Configure roles

The user must configure `pluginConfiguration.local.hostChildWork` in the profile. `roles` contains explicit bindings with `origin: "local:sypi-subagents"`, `packageId: "subagents"`, and `contributionId: "delegate"` for commands or `"delegate-tool"` for the model tool. Bindings also require `roleId`, `revision`, `label`, `credentialReference`, `modelReference`, `effort` (or null), `instructions`, `tools`, and `fileGrantIds`. Provider credential/model references must already exist in the host. Roles are not discovered from package text and packages cannot approve themselves. Configure a separate binding per contribution that needs access.

`limits` has `providerRequests`, `active`, `queued`, and `total` (defaults 2/2/8/16). These are host-enforced, user-configurable limits, not unlimited parallelism. `hostSelections.tools` must explicitly select this package's `delegate-tool` to expose it to a model. Role tools must be a subset of the admitted parent's tools, and child file grants cannot exceed its authority.

## Use

`/delegate <role> <task>` admits a package-attributed, model-free structured root in the current session. Only its child calls the selected role provider. The host awaits and joins the child, durably accepts its handoff, and records the untrusted result in the session transcript; the next user request sees it. Unknown/unoffered roles are refused. This effect is unavailable to model tools, observations, view actions, initialization and unsolicited package work.

During a model turn, `delegate-tool` takes `{ "role": "review", "task": "Review the explicit task" }`, requests consent for that exact tool invocation, discovers the role offers and effective limits, starts one child and awaits its result. Results are untrusted context, never execution approval. It does not invoke the command-only effect.

Both command handoffs and model-tool results disclose the effective provider-request, active, queued and total limits in the portable panel. The command-only capability is excluded from model-tool admission even when the profile's broader permission ceiling includes it.

The portable panel reports current invocation status and results. The host queue is the authoritative live and restart status view: Stop cascades from the parent to children, the parent joins them before retirement, and after restart unfinished children appear interrupted/stopped or unknown, never auto-resumed. Delegation is one level only. There is no background delegation, automatic retry or resume command in this package.

## Focused tests

After building and packing this package, use the root canonical runner:

```sh
node scripts/test.mjs --process-scope group --files plugins/subagents/test/application.test.ts --external-inputs .cache/external-inputs.json --deadline-ms 120000
```
