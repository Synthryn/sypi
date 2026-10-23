# Planning and change-review package

Optional, separately installed `@sypi/plan`; absent from the core artifact and startup. Requires Node 22.23.2 and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies. No hooks, provider, loop, or reviewer registration.

## Build and install

From a prepared SyPi checkout, run the canonical `npm run build` first. Then:

```sh
cd plugins/plan
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false
npm run build
npm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-plan-0.1.0.tgz` and its SHA-256 digest. Review the declared runtime, capabilities and impact before installation. Enable for the desired profile; installation is not a permission grant. No restart is required for install or removal.

## Plans and stages

`/plan <text>` creates a checklist (1–4096 UTF-8 bytes); `/plan` opens retained plans. Public command arguments are `{ "text": "your plan" }`; `null` or `{}` opens without creating. Previous/Next browse plans; Advance stage checks the next stage, and Mark done completes the checklist. These manual counters are not review results or approval.

Edit **Stages for new plans (JSON array)**, then **Save stages**. Defaults are Outline, Review, Verify. Supply 1–16 nonempty criteria/stage labels of at most 128 UTF-8 bytes. Saved stages apply to future plans and future review requests; existing plans and requests retain their captured stages.

## Advisory change review

1. Create a plan, then use `/review change.ts,tests/change.test.ts` (public arguments `{ "text": "change.ts,tests/change.test.ts" }`). Alternatively enter file names in **Review files** and press **Request change review** on a selected plan. Use 1–16 unique workspace-relative names; commas in file names are unsupported. A new request replaces that plan's previous review only; it does not alter checklist completion.
2. In the trusted profile editor, explicitly select the `local:sypi-plan` / `plan` / `review` model tool. Keep the core loop and your chosen provider/model. The package cannot select itself or appoint a reviewer.
3. Submit an ordinary message naming the same files: “Inspect my plan review request and read only change.ts and tests/change.test.ts in the same model round, review every requested stage, then submit findings. Do not write files or run commands.” Approve each tool invocation and any core file-read consent separately. `/review` and the view action only create requests: they do not silently submit model work.
4. The core model calls `review` with `{ "mode": "inspect" }`, reads the named files through its permitted core read tools, then calls `review` with `mode: "submit"`, the returned `requestId`, `files: [{path,text}]`, and `stages: [{stage,findings:[{severity,location,text}]}]`. Supply files and stages in requested order. Every stage must have a findings array (empty means no findings); severities are `info`, `warning`, or `error`, and locations must name a requested file, optionally followed by `:line`. Missing stages, stale/completed requests, invalid locations, and oversized results are refused without replacing retained results.

The portable panel displays the request and structured results linked to its plan. Findings include stage, severity, location and text. Results retain the exact supplied file text, not just a file name; they remain advisory model output, not verified workspace provenance or independent command review. Reopening a plan does not call a model or resume a request. Change the provider/model using trusted profile settings, never plugin state.

The core currently admits three model requests per turn. Reading named files alongside inspection allows submission in the second round and a final response in the third. A provider that serializes these calls may exhaust that ceiling after retaining the review; inspect `/plan` before asking for another turn. Never blindly repeat a completed submission. Package results do not imply the enclosing model turn completed successfully.

**Public API route:** packages have namespace `state.read`, not workspace file-read or diff effects. `model.request` is available only inside an admitted selected-loop turn, not from standalone commands. This package therefore registers a per-consent model tool and uses the existing core model/read path; it does not use private runtime imports, direct filesystem access, commands, or network requests. Named-file sets are supported, not automatic workspace diff capture. The user must submit the ordinary core turn after requesting review. Review quality, reading completeness and model-generated findings depend on the configured provider. Each review normally uses two plugin tool calls plus file reads and model continuations; counts/tokens depend on the provider and file set and are not bounded estimates. Disabled/unselected tools add no model schema bytes.

## Authority, limits and retention

The manifest requests only package-local `state.read`, `state.write` (durable compare/exchange), and `presentation.publish`. Tool consent grants no nested workspace or network authority. The package cannot approve commands, change execution mode, or appoint itself reviewer. “Read-only” describes workspace/external effects, not package-local storage. The core turn retains the user's ordinary permissions; the review tool's instructions are not an OS sandbox. SyPi does not sandbox arbitrary Node process code.

The runtime's `admission: "read-only"` submission ceiling excludes plugin model
tools, including this package's inspect/submit tool. The workflow above does not
yet use that ceiling and must not be treated as host-enforced read-only review.
The package has no standalone host model-submission effect; its instructions
alone do not remove the enclosing core turn's edit, write or command authority.

Preferences, plans and review results are profile-scoped in the package namespace. A concurrent stale save is refused, never overwritten; reopen `/plan` to refresh. Invalid/incompatible stored data is retained, not reset. Storage is bounded to 64 plans and 48,000 serialized bytes; each retained review is limited to 12,000 serialized bytes, each supplied file to 8192 characters. Full storage refuses additions without eviction; choose smaller file sets.

Remove with **keep data** (ordinary removal). SyPi detaches commands/view/tool registrations; plans, preferences and results remain. Reinstall the same origin/package identity for the same profile and invoke `/plan` to see them again, including after application restart. Do not manually delete the state directory if you want retention. No automatic execution or resume occurs.
