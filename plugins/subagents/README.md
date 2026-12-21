# Subagents

Separately installed `@synthryn/sypi-subagents`; absent from the core artifact and default prompt. It declares `/delegate`, the `delegate-tool` and `delegate-apply` model tools (per-tool consent), and a portable session-panel status view. It has no runtime package dependencies beyond the user-provided Node 22 runtime; SDK code is bundled at build time. Child provider calls, context bytes and token cost depend on the chosen role/task and are not zero or known in advance.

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

## Package settings

- **Nesting depth** (`maxDepth`, default 2, 1 to 4): how many levels of delegation one request may reach; a spawn past it is refused.
- **Disabled roles** (`disabledRoles`): comma-separated role ids that are refused even when the profile binds them.
- **Child's unfinished jobs** (`pendingJobs`, default `handoff`): when a child finishes while its own background jobs still run, report them (`handoff`), wait for them (`wait`) or stop them (`cancel`).
- **Auto-parallel items** (`autoParallel`, default off): lets `delegate` take `role` plus `items` (`{task, files?, after?}`). Items that share a file, or list an earlier item in `after`, stay with one helper and run in order there; every other group is its own parallel helper through the same pool, bounded by the host's active limit. More groups than the host's active plus queued limit is refused before anything starts; one helper failing does not stop the others, and results come back per group. Shared facts go in `context` (gathered once by the parent) and the parent does the integration and summary. With the setting off, `items` is refused.
- **Deliver results**, **Hold window**, **Fork from history**, **ACP agent command** (`deliver`, `holdSeconds`, `forkHistory`, `acpCommand`): see Delivery, forking and the ACP backend below.
- **Completion probe** (`completionProbe`, default on): a child that reports `completed` but returns no answer, or ends on its next step ("Let me now...", a trailing colon), is revived once on its own transcript with a nudge to finish; if it still stops short, or cannot be revived, the result is flagged as unfinished. A child with a normal final answer is left alone and costs nothing extra. Not applied to structured (`outputSchema`) runs, which have their own retry.
- **Account pool** (`accountPool`, default `off`): spreads children over the signed-in accounts the person approved for their model: `round-robin` picks the account with the fewest children started this session, `least-used` the fewest running now. It needs the same model listed on several accounts in `subagents.allowedModels`; an account that is signed out is skipped, and the first listed wins a tie. Routing otherwise follows `models.accountRouting`.
- **Per-role model and tier** (`roleOverrides`): `role=model effort pool tier:name; role2=...`, for example `scout=gpt-5-mini low least-used tier:flex`. After the `=` come up to five words in any order: a model (from `subagents.allowedModels`), an effort, an account pool, compaction (`compact:<tokens>` sets the child's threshold, `native` or `nonative` turns native compaction on or off for it; unset inherits the parent's exactly) and a service tier written `tier:` plus `auto`, `default`, `flex`, `priority`, `standard_only` or `fast`. A model or effort named on the call wins over it; an effort without a model is ignored. The tier needs no model and is applied to that role's children only (other roles keep the session's tier); a model that does not take the tier ignores it, and an unknown tier is refused. MCP servers are not overridable here: they belong to the role's tool targets.

A spawn may pass `tools` to narrow a role's tools; naming one the role does not hold is refused. MCP servers a role may use are the `mcp` tool targets in its profile binding.

## Use

`/delegate <role> <task>` admits a package-attributed, model-free structured root in the current session. Only its child calls the selected role provider. The host awaits and joins the child, durably accepts its handoff, and records the untrusted result in the session transcript; the next user request sees it. Unknown/unoffered roles are refused. This effect is unavailable to model tools, observations, view actions, initialization and unsolicited package work.

During a model turn, `delegate-tool` takes `{ "role": "review", "task": "Review the explicit task" }`, requests consent for that exact tool invocation, discovers the role offers and effective limits, starts one child and awaits its result. Results are untrusted context, never execution approval. It does not invoke the command-only effect.

### Parallel children and worktrees

`delegate-tool` also takes `{ "tasks": [{ "role", "task", "isolate"? }, ...] }` (1 to 16): the children run through a pool bounded by the effective `active` limit (the SyPi client's `subagents.parallel` setting, default 4, overrides the profile's `active`; the rest of the call waits for a slot). The tool result summarises every child in order; one failing child never discards its siblings' results. Stop (or cancelling the call) cancels every child and starts no more; no completed child is replayed. A call's budget is 15 minutes by default (`tool-deadlines`).

`isolate: true` (per task, or beside a single `role`/`task`) runs that child in its own git worktree on its own branch, branched from the workspace's HEAD, under the runtime's managed `worktrees` directory. It needs a git workspace and gets file tools only, no commands. The result shows the child's changed files, a diff stat and a patch preview. The model then calls `delegate-apply` with `{ "child": "<id>", "action": "apply" | "discard" }`; each call needs the person's approval. Apply merges the patch into the workspace files and leaves them uncommitted; it is refused, keeping the worktree, when the files changed in a conflicting way. Apply and Discard remove the worktree and branch; a worktree still unsettled when the turn ends is removed too, so settle isolated children in the same turn.

### Context, models, structured answers, background and role files

These fields of `delegate-tool` (all optional, top level or per task) are bounded by the person's `subagents.*` settings:

- `context`: background text (at most 16 KiB). At the top level it goes to every child; inside a task it goes to that task's child only, after the top-level text.
- `model`, `effort`: choose a model from the person's `subagents.allowedModels` list and an effort that list allows, at most `subagents.maxEffort`. Anything else is refused; the approved models are listed in each result. This never changes the role's tools or file grants.
- `outputSchema`: JSON text of a small JSON Schema (`type`, `properties`, `required`, `items`, `enum`, `additionalProperties`). The child is asked to answer with JSON only; the answer is checked and, if it does not fit, one fresh child is told what was wrong. A second failure is reported as invalid, never as a result. `subagents.structured` off ignores the schema.
- `background: true`: start the children and return at once with their ids (at most `subagents.maxBackground` at a time, default 3; 0 turns it off). Each result is left in the session as a message when the child ends. A background child still belongs to the turn that started it: Stop cancels it, and the turn does not finish before it does, so a result that arrives after the model's last answer starts a short turn of its own to read it. Not combined with `isolate` or `outputSchema`.
- Isolated copies: with `subagents.isolationBackend` set to `copy-on-write` the copy is made by the `ovnfs` tool (it must be installed; SyPi never installs it, and an isolated result recommends the setting when `ovnfs` is on the PATH). `subagents.isolatedCommands` set to `ask` lets an isolated child ask to run commands in its own copy; every command asks the person, no remembered approval applies.
- Role files: `*.md` files in the workspace's `.sypi/agents`, the person's `agents` folder in the SyPi home and each `subagents.rolesDirs` folder add roles. The workspace's `.claude/agents` folder is read too, so Claude Code agent files load. The header (`---`) holds `name`, `label` or `description`, `tools` (a list, any case, that can only narrow the profile's role), `model` (used only when it is in `subagents.allowedModels`; `inherit` or an unlisted alias such as `sonnet` keeps the role's own model) and `skills` / `autoloadSkills` (skill folder names whose `SKILL.md` in the sibling `skills` folder, up to 8 KiB each, is appended to the instructions); the text after it is the role's instructions. A role file keeps the profile role's provider binding and file grants, so it never adds authority. The profile's own roles with the same name win.

Plugin repin: `subagents`.

Both command handoffs and model-tool results disclose the effective provider-request, active, queued and total limits in the portable panel. The command-only capability is excluded from model-tool admission even when the profile's broader permission ceiling includes it.

The portable panel reports current invocation status and results. The host queue is the authoritative live and restart status view: Stop cascades from the parent to children, the parent joins them before retirement, and after restart unfinished children appear interrupted/stopped or unknown, never auto-resumed. Delegation is one level only. There is no automatic retry or resume: a child is revived only when the person or the model asks (see Detached agents).

### Delivery, forking and the ACP backend

- **Deliver together** (`deliver` on a call, or the `deliver` setting, default `each`): with `together` the call holds its helpers' results and returns them in one result; a `background` request is awaited rather than answered later. After its own helpers end, the call waits for sibling helpers of the same request that are still running (**Hold window**, `holdSeconds`, default 3, 0 to 30); the window restarts each time a sibling finishes, and the siblings' results are appended. A cancelled call stops waiting at once.
- **Fork from history** (`fork: true` on a task; needs the `forkHistory` setting, **off by default**): the child starts with the parent's conversation so far (user and assistant text, at most 12000 characters, older turns dropped first) as untrusted background, in addition to its own task. It costs context tokens per child. With the setting off a task with `fork` is refused before anything starts.
- **ACP backend** (`backend: "acp"` on a task; needs the `acpCommand` setting, empty and **off by default**): runs the task on an Agent Client Protocol agent, for example Codex or Claude Code through its ACP adapter, as a child process of the plugin: `acpCommand` is the command line (words split on spaces, double quotes group a word, no shell). The agent runs outside SyPi's own grants and tool approval, in the workspace folder, and is billed to its own account. This client gives it no file or terminal access and cancels every permission request, so it can only do what its own sandbox allows without asking. Each task starts a fresh process; it ends after the reply or 15 minutes. The result is returned as untrusted text. It cannot be combined with `isolate`, `outputSchema`, `tools`, `background` or `detached`.

### Detached agents, messages and revive

- `detached: true` (on `delegate-tool`): start the children and return at once; they keep running after the turn that started them, bounded by the session and by `subagents.maxDetached` (default 0, off). Each result arrives as a message. Not combined with `isolate`, `outputSchema` or `background`.
- `agent-message` (`agent`, `text`): a follow-up for one agent of the session, queued as a working agent's next input; a finished or stopped agent is revived with it.
- `agent-revive` (`agent`, optional `text`): resume a finished or stopped agent from its saved transcript, on its original role and grants, as a new run with a new id. Needs `subagents.revive` (default on); only the person or the model asks, never automatically. Isolated agents cannot be revived.
- `agent-collect` (`agents`, `wait`): the state and, once finished, the result of named agents; results are untrusted context.
- `subagents.directorMode` (off) adds coordination guidance to the `delegate-tool` description.
- `subagents.autoApprove` (off) skips the tool approval for `delegate-tool`, `agent-message`, `agent-revive` and `agent-collect`; each helper is model-billed. `delegate-apply` and any tool that asks on every call always ask.

## Focused tests

After building and packing this package, write the prepared input list and use the root canonical runner:

```sh
node scripts/test-inputs.mjs .cache/external-inputs.json --plugins
node scripts/test.mjs --process-scope group --files plugins/subagents/test/application.test.ts --external-inputs .cache/external-inputs.json --deadline-ms 120000
```
