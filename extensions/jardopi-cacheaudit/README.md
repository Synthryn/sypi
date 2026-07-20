# jardopi-cacheaudit

Prompt-cache stable-prefix audit (T-259) — a deterministic, **zero-LLM** lint that flags volatile content sitting in the cached prefix, where a single changed byte voids every cache breakpoint after it and turns cache-reads into (pricier) cache-writes. Higher cache-hit rate directly cuts the metered-fallback bill; the payoff is observable via the existing `cache N%` statusline metric (core `cacheHitPercent`, `session-usage.ts`).

**What it audits.** The assembled _stable prefix_ — the deepest, most-reused region of the request:

- the **system prompt** (`ctx.getSystemPrompt()`),
- the **tool definitions** (`pi.getAllTools()` — names, descriptions, prompt guidelines, and parameter schemas),
- the **leading conversation messages** captured each turn from the `context` hook, excluding the live tail turn (volatile content in the turn being re-sent uncached anyway is expected, not a finding).

**Volatile-pattern heuristics** (deterministic string/structure scans, high-to-low confidence):

- `iso-date` — an interpolated `YYYY-MM-DD` (changes at least daily). **high**
- `clock-time` — a wall-clock time with am/pm, a timezone, or seconds (a bare `HH:MM`, and so `file:line` columns, deliberately do not fire). **high**
- `unix-timestamp` — a 2020-2033 second/millisecond epoch (longer digit runs, e.g. card numbers, are excluded by the word boundary). **high**
- `uuid` — a per-session/request id. **high**
- `mode` — a run mode / permission flag (`mode: bypassPermissions`, `thinking_level = …`). **high**
- `email` / `identity` — an email, an OS-username-bearing home path (`/Users/<name>`), or a `username` token (per-user/per-machine identity that fragments the cache). **medium**
- `hex-token` — a long hex run, often a session id (but may be a stable content hash). **advisory**
- `tool-order` — the tool list is not in a canonical (sorted) order, so a varying registration order would reorder the serialized tool block. **advisory**
- `json-key-order` — a tool's parameter-schema key order is not canonical, so a varying key-insertion order would change the bytes. **advisory**

Each finding names its region (system prompt is worst — deepest cache reuse) and recommends **moving the value to the tail** (a late system-reminder or the live user turn, re-sent uncached anyway), or, for the two structural risks, **canonicalizing** the order.

**Surfaces (one registration).**

- **`/cacheaudit`** (on demand) — full audit of the last-assembled prefix, rendered to the UI. The only command; registers **no model-facing tool** (L2). A diagnostic the user runs, not the model — so a command, not a tool `op`.
- **`context` hook** (periodic) — captures the prefix each turn for the command and, **once per session** and only when opted in, notifies if a HIGH-severity item is voiding the cache. Read-only: it never mutates the context.

**Profile config** (`cacheaudit` key): `auto` (default `false`) enables the passive once-per-session notice. Default off keeps the on-demand command the primary surface and the default path free of nags; read defensively off the active profile (core's `Profile` type does not declare the key).

**Laws.** L1: imports only `jardopi-core` (via `config`) plus host types — the pure `audit`/`detectors` modules import nothing. L2: one command, zero tools. L3: no state outside the session — the prefix snapshot and once-per-session latch are in-memory. The audit is bounded and deterministic; the config reader and passive gate are injectable (`registerCacheAudit(pi, deps)`) so the wiring is driven without a host in `test.ts`.
