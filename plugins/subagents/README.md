# Subagents

Separately installed `@sypi/subagents`; absent from the core artifact and default prompt. It declares `/delegate`, the `delegate-tool` and `delegate-apply` model tools (per-tool consent), and a portable session-panel status view. It has no runtime package dependencies beyond the user-provided Node 22 runtime; SDK code is bundled at build time. Child provider calls, context bytes and token cost depend on the chosen role/task and are not zero or known in advance.

## Build and install

From the repository root, run the canonical `pnpm run build`. Then in `plugins/subagents`:

```sh
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

Review and approve `sypi-subagents-0.1.0.tgz` through SyPi's managed package installation UI. Installation does not grant child authority. Enable/disable/remove uses the ordinary managed package lifecycle; disabling drains existing work before switching, and cancel-and-disable cascades Stop. Session and child receipts are retained; no arbitrary code-unload claim is made.

## Configure roles

Enabling this package in a profile that has none of its roles binds the two defaults its manifest suggests (`childRoles`: `general` and `reviewer`, for the command and the model tool) to the profile's own model; they can read files only where the host holds a read grant. To choose your own, configure `pluginConfiguration.local.hostChildWork` in the profile (explicit bindings are never replaced). `roles` contains explicit bindings with `origin: "local:sypi-subagents"`, `packageId: "subagents"`, and `contributionId: "delegate"` for commands or `"delegate-tool"` for the model tool. Bindings also require `roleId`, `revision`, `label`, `credentialReference`, `modelReference`, `effort` (or null), `instructions`, `tools`, and `fileGrantIds`. Provider credential/model references must already exist in the host. Roles are not discovered from package text and packages cannot approve themselves. Configure a separate binding per contribution that needs access.

`limits` has `providerRequests`, `active`, `queued`, and `total` (defaults 2/2/8/16). These are host-enforced, user-configurable limits, not unlimited parallelism. `hostSelections.tools` must explicitly select this package's `delegate-tool` to expose it to a model. Role tools must be a subset of the admitted parent's tools, and child file grants cannot exceed its authority.

Optional fallback chains: `pluginConfiguration.local.hostChildWork.fallbacks` maps a `roleId` to an ordered list of `{ "credentialReference", "modelReference" }` alternatives (at most 8). When the role's own model has no available binding, or an attempt fails with a classified provider error or rate limit, the host moves to the next one; a stopped run or any other failure never falls back. The snapshot records `served` (the model that ran and which earlier ones were passed over, with `unavailable`, `provider-error` or `rate-limit`). The SyPi client's `subagents.fallbacks` setting overrides the profile chain for a role live. The default host executor does not yet classify provider failures, so today only an unavailable binding triggers a fallback there.

## Use

`/delegate <role> <task>` admits a package-attributed, model-free structured root in the current session. Only its child calls the selected role provider. The host awaits and joins the child, durably accepts its handoff, and records the untrusted result in the session transcript; the next user request sees it. Unknown/unoffered roles are refused. This effect is unavailable to model tools, observations, view actions, initialization and unsolicited package work.

During a model turn, `delegate-tool` takes `{ "role": "review", "task": "Review the explicit task" }`, requests consent for that exact tool invocation, discovers the role offers and effective limits, starts one child and awaits its result. Results are untrusted context, never execution approval. It does not invoke the command-only effect.

### Parallel children and worktrees

`delegate-tool` also takes `{ "tasks": [{ "role", "task", "isolate"? }, ...] }` (1 to 16): the children run through a pool bounded by the effective `active` limit (the SyPi client's `subagents.parallel` setting, default 4, overrides the profile's `active`; the rest of the call waits for a slot). The tool result summarises every child in order; one failing child never discards its siblings' results. Stop (or cancelling the call) cancels every child and starts no more; no completed child is replayed. A call's budget is 15 minutes by default (`tool-deadlines`).

`isolate: true` (per task, or beside a single `role`/`task`) runs that child in its own git worktree on its own branch, branched from the workspace's HEAD, under the runtime's managed `worktrees` directory. It needs a git workspace and gets file tools only, no commands. The result shows the child's changed files, a diff stat and a patch preview. The model then calls `delegate-apply` with `{ "child": "<id>", "action": "apply" | "discard" }`; each call needs the person's approval. Apply merges the patch into the workspace files and leaves them uncommitted; it is refused, keeping the worktree, when the files changed in a conflicting way. Apply and Discard remove the worktree and branch; a worktree still unsettled when the turn ends is removed too, so settle isolated children in the same turn.

Both command handoffs and model-tool results disclose the effective provider-request, active, queued and total limits in the portable panel. The command-only capability is excluded from model-tool admission even when the profile's broader permission ceiling includes it.

The portable panel reports current invocation status and results. The host queue is the authoritative live and restart status view: Stop cascades from the parent to children, the parent joins them before retirement, and after restart unfinished children appear interrupted/stopped or unknown, never auto-resumed. Delegation is one level only. There is no background delegation, automatic retry or resume command in this package.

## Focused tests

After building and packing this package, use the root canonical runner:

```sh
node scripts/test.mjs --process-scope group --files plugins/subagents/test/application.test.ts --external-inputs .cache/external-inputs.json --deadline-ms 120000
```
