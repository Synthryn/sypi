# Claude Code + OpenCode → Pi: Migration & Extension Research

Consolidated single-file version of this research folder. Original per-topic files (00–07) are still present if you want the split view.

> **Round 2 (deeper feature-mining for building up Pi):** see [`08-feature-survey-round-2.md`](08-feature-survey-round-2.md) — covers the harnesses round 1 skipped (Goose, Codex CLI, Gemini CLI), solves the "Lemon" mystery (it's `z80dev/lemon`, a Pi-inspired cousin — the best available blueprint), and ends with a 66-item master build backlog + a stone-by-stone build order. Full cited per-harness detail is in `_research/{lemon,goose,codex,gemini,gaps}.md`. Two headline updates to round 1: **Lemon found**, and **ACP** (`pi-acp` already exists) largely resolves the Claude-subscription billing gap.
>
> **Round 2b (the LemonHarness paper):** see [`09-lemonharness-paper.md`](09-lemonharness-paper.md) — deep read of the arXiv **LemonHarness Technical Report** (2606.24311, Lenovo Research — a _different_ Lemon from the harness you run). Its standout idea is a **time-aware phase scheduler** (Explore/Implement/Validate/Reserve budget phasing, injected every turn) — genuinely novel vs. every other harness surveyed, cheap to build as a Pi `context`-hook extension. Adds 2 new stones to the backlog (time-aware phasing; acceptance-criteria rule priors). Caveat: strong benchmark numbers but no ablations/baselines, so adopt the mechanisms for being sound+cheap, not because the numbers prove them.

**Process note:** the automated deep-research workflow's synthesis step broke on the first run (returned placeholder stub data, wrote nothing). Recovered the underlying 96 verified claims from the run journal and hand-synthesized sections 1–7 below. The second run (feature survey, section 8) synthesized cleanly on its own. One subagent was flagged by the sandbox for fetching a page describing where Pi stores its own config (`~/.pi/agent/`) — reviewed, it's Pi's own public docs about its own file layout, not access to _your_ credentials. Noted for transparency, not treated as a real incident.

## Table of contents

1. [Overview & recommendation](#1-overview--recommendation)
2. [Your current Claude Code setup](#2-your-current-claude-code-setup)
3. [Your current OpenCode setup](#3-your-current-opencode-setup)
4. [Pi coding agent — verified overview](#4-pi-coding-agent--verified-overview)
5. [Capability mapping — CC/OpenCode → Pi](#5-capability-mapping--ccopencode--pi)
6. [Migration / setup guide](#6-migration--setup-guide)
7. [Writing Pi extensions](#7-writing-pi-extensions)
8. [Feature survey: what to steal from other coding agents](#8-feature-survey-what-to-steal-from-other-coding-agents)
9. [Round 3: senpi, pi-claude-auth, oh-my-pi Grok OAuth](#9-round-3-senpi-pi-claude-auth-oh-my-pi-grok-oauth)

---

## 1. Overview & recommendation

Pi ([pi.dev](https://pi.dev/), [github.com/earendil-works/pi](https://github.com/earendil-works/pi)) is a minimal terminal coding agent built by **Mario Zechner** (GitHub: badlogic) under Earendil Inc. It is explicitly the opposite design philosophy from Claude Code: a small, inspectable core (system prompt under 1,000 tokens, four built-in tools: read/write/edit/bash) that you extend yourself via TypeScript, rather than a large turnkey product with a plugin marketplace. The author's own stated reason for building it: Claude Code and OpenCode inject content into the context window without visibility/consent, making behavior hard to predict — Pi's design goal is that you can see and control everything in context.

**Claude Code is a product; Pi is a construction kit.**

**Ports over cleanly (low effort):**

- All `SKILL.md`-format skills (cloudflare-*, wrangler, turnstile-spin, superpowers skills, caveman skill itself, etc.) — Pi natively loads `SKILL.md` folders, same convention CC uses.
- The caveman _communication-mode_ skill specifically (it's just a SKILL.md).

**Rebuildable with real work (medium effort, Pi has the primitives):**

- rtk's token-optimizing hook → Pi extension using `pi.on('tool_call', ...)`.
- claude-hud statusline → Pi extension using its custom-footer/header TUI hooks.
- Custom subagents (code-reviewer, debugger, tracer, etc.) → no native Pi sub-agent primitive; Pi's own examples show a pattern for this via extensions, or via tmux-spawned `pi` instances.
- MCP access to context7/serena/filesystem/chrome-devtools/codegraph/etc → Pi has **no built-in MCP client** (deliberate design choice, cited as "7-14K token overhead"). You'd depend on a third-party extension (`pi-mcp`) — see §4.

**Real gaps (no clean equivalent found):**

- claude-mem / opencode-mem style persistent, searchable cross-session memory — nothing native in Pi. Session history is saved (JSONL, resumable, branchable) but that's not an indexed observation database.
- oh-my-opencode-slim's multi-model agent roster (7 roles, each pinned to a specific model) — would need to be hand-rebuilt as a custom extension or tmux orchestration.
- Claude subscription billing: **Pi cannot draw on a Claude Max/Pro subscription** — Anthropic has blocked third-party OAuth, so Pi use against Anthropic models means separate API billing.

**Verdict:** worth trying as a side-by-side experiment, not a same-day cutover. The MCP gap and the sub-agent gap are the two things that will make it feel most different day-to-day — both are solvable but need extensions you write yourself.

---

## 2. Your current Claude Code setup

Inventoried directly from `~/.claude/` on this machine.

### Enabled plugins (`~/.claude/settings.json` → `enabledPlugins`)

| Plugin               | Marketplace             | Purpose                                                                                                      |
| -------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| caveman              | JuliusBrussee/caveman   | Ultra-compressed communication mode + cavecrew subagents (builder/investigator/reviewer)                     |
| chrome-devtools-mcp  | claude-plugins-official | Browser automation/devtools via MCP                                                                          |
| claude-hud           | jarrodwatts/claude-hud  | Statusline, drives `/Users/dev/.local/bin/cs`                                                              |
| claude-md-management | claude-plugins-official | CLAUDE.md auditing/maintenance                                                                               |
| claude-mem           | thedotmack/claude-mem   | Persistent cross-session memory/observations, MCP-backed, includes a search/knowledge-agent layer            |
| code-simplifier      | claude-plugins-official | Post-hoc code simplification pass                                                                            |
| context7             | claude-plugins-official | Live library/framework docs retrieval via MCP                                                                |
| github               | claude-plugins-official | GitHub integration                                                                                           |
| greptile             | claude-plugins-official | Code search/review                                                                                           |
| serena               | claude-plugins-official | Semantic code navigation (symbols, references) via MCP + LSP                                                 |
| skill-creator        | claude-plugins-official | Tooling for authoring new skills                                                                             |
| superpowers          | claude-plugins-official | Skills framework: brainstorming, TDD, systematic-debugging, writing-plans, subagent-driven-development, etc. |
| typescript-lsp       | claude-plugins-official | TypeScript language server integration                                                                       |

`oh-my-claudecode@omc` is installed but disabled (`false`).

### MCP servers (global, `~/.claude.json`)

`context7`, `filesystem`, `headroom` (context-compression tool), `serena` — all launched via `npx`/`uvx`.

### Custom subagents (`~/.claude/agents/*.md`)

`code-reviewer`, `scientist`, `qa-tester`, `security-reviewer`, `test-engineer`, `debugger`, `code-simplifier`, `tracer`, `git-master`, `verifier` — markdown files with YAML frontmatter, launched via the `Agent`/Task mechanism as isolated sessions.

### Custom skills (`~/.claude/skills/*`)

Cloudflare family (cloudflare, cloudflare-one, cloudflare-one-migrations, cloudflare-email-service, durable-objects, wrangler, workers-best-practices, sandbox-sdk, agents-sdk), plus impeccable (frontend design), ai-slop-cleaner, web-perf, turnstile-spin, product-launch-audit (+ workspace), vibecoded (unslop-text/ui/code). All `SKILL.md`-format.

### Hooks (`~/.claude/hooks/`)

- `PreToolUse` (matcher: `Bash`) → `rtk hook claude` — rtk is a Rust CLI proxy that rewrites/filters commands for token savings (60–90% claimed) before they run.
- `SessionStart` → `herdr-agent-state.sh`.
- Also present but not wired into `settings.json`'s hooks block directly (likely invoked by plugins): `code-simplifier.mjs`, `keyword-detector.mjs`, `persistent-mode.mjs` (caveman mode persistence), `post-tool-use.mjs`, `post-tool-use-failure.mjs`, `pre-tool-use.mjs`, `session-start.mjs`, `managed-hooks-registry.cjs`.

### Statusline

`claude-hud` plugin drives `/Users/dev/.local/bin/cs`, a `uv`-installed Python tool (`claude-statusbar`), refreshing every 1s.

### How official Claude Code plugins actually work (verified against current docs)

- A **plugin** is a self-contained directory that can bundle skills, agents (subagents), hooks, MCP servers, LSP servers, and monitors. Only `plugin.json` needs to live inside `.claude-plugin/`; every other component directory (`skills/`, `agents/`, `hooks/`, `commands/`) sits at the plugin root. ([source](https://code.claude.com/docs/en/plugins-reference))
- Plugin-bundled MCP servers (via `.mcp.json` or inline in `plugin.json`) auto-start when the plugin is enabled and appear as normal MCP tools.
- Hooks support five types (command, http, mcp_tool, prompt, agent) across the standard lifecycle events (SessionStart, PreToolUse, PostToolUse, Stop, SessionEnd, PreCompact/PostCompact, UserPromptSubmit). `PreToolUse` hooks can block an action by exiting with code 2.
- Plugin-provided subagents are markdown+YAML frontmatter (`name`, `description`, `model`, `effort`, `maxTurns`, `tools`, `disallowedTools`, `skills`, `memory`, `background`, `isolation` — only valid `isolation` value is `"worktree"`). For security, plugin-shipped agents **cannot** define their own `hooks`, `mcpServers`, or `permissionMode`.
- Marketplaces are declared via `.claude-plugin/marketplace.json`, with source types: relative path, GitHub, direct URL, git-subdir, npm — with optional ref/SHA pinning for reproducible installs.
- Four install scopes, each mapped to a specific settings file: `user` (`~/.claude/settings.json`, default/personal), `project` (`.claude/settings.json`, team/VCS-shared), `local` (`.claude/settings.local.json`, gitignored/personal-per-project), `managed` (org policy, read-only).
- `settings.json` resolves via a five-layer precedence merge: user < project < project-local < CLI flags < enterprise-managed (a policy floor that cannot be relaxed by lower layers).
- Path variables avoid hardcoding: `${CLAUDE_PLUGIN_ROOT}` (install dir, changes on updates), `${CLAUDE_PLUGIN_DATA}` (persistent state that survives updates), `${CLAUDE_PROJECT_DIR}`.
- MCP servers can be declared in five places (user/project/project-local settings, a repo-distributed `.mcp.json`, or `--mcp-config` CLI flag) over three transports: `stdio` (default, local binary), `streamable-http` (preferred remote transport), `sse` (deprecated/legacy).
- **Skills vs. subagents, architecturally:** a skill runs _inside_ the same session/context as its caller (invoked as a tool call, not a slash command). A subagent is an independent session and — notably — cannot present interactive permission prompts to the user; if a subagent's tool call matches an "ask" permission rule, it's auto-denied rather than prompted. This matters directly for the Pi mapping in §5, since Pi has no subagent primitive at all.
- Plugins are a real code-execution security surface: hooks run shell commands, MCP/LSP servers are spawned processes, and a plugin's `bin/` can add executables to PATH. Claude Code's mitigations are workspace trust gating, SHA pinning, and managed-settings allowlisting — not sandboxing.

---

## 3. Your current OpenCode setup

Inventoried directly from `~/.config/opencode/` and `~/.opencode/`. Version: `opencode 1.17.12`.

### Core config (`~/.config/opencode/opencode.json`)

- **Provider pinning**: `deepseek/deepseek-v4-pro` and `deepseek/deepseek-v4-flash`, both pinned hard to the `deepseek` provider via OpenRouter (`allow_fallbacks: false`) — a deliberate cost/quality choice, not OpenRouter's default load-balancing.
- **Plugins loaded**: `@cortexkit/opencode-magic-context@latest`, `oh-my-opencode-slim`, `opencode-pty`.
- **Native agents disabled**: `explore`, `general`, `build`, `plan` are all turned off in favor of oh-my-opencode-slim's own agent roster.
- **Permissions**: edit/bash/webfetch/external_directory all set to `allow` (no prompting).
- **MCP servers**: `codegraph` (local, `codegraph-mcp`), `chrome-devtools` (`npx chrome-devtools-mcp@latest`), `fff` (local, `fff-mcp`), `memory` (`@modelcontextprotocol/server-memory`, file-backed at `~/.opencode/memory/memory.json`), `sequential-thinking` (`@modelcontextprotocol/server-sequential-thinking`).
- **Compaction**: manual only (`auto: false`), 85% threshold, 8000 reserved tokens, no pruning.

### oh-my-opencode-slim (`oh-my-opencode-slim.jsonc`)

A 7-role agent roster, each a distinct persona/model pin, switched by a `preset` string (`personal` vs `work` — same roles, different model assignments per machine):

| Role         | Personal preset model |
| ------------ | --------------------- |
| orchestrator | deepseek-v4-pro       |
| fixer        | deepseek-v4-pro       |
| oracle       | deepseek-v4-pro       |
| librarian    | deepseek-v4-flash     |
| explorer     | deepseek-v4-flash     |
| designer     | deepseek-v4-flash     |
| observer     | deepseek-v4-flash     |

Rule of thumb baked into the config: correctness-critical roles (fixer, oracle) get the "pro" model; everything else gets "flash." Also configures a tmux-style multiplexer (`main-vertical` layout), fallback/retry behavior (35s timeout, 1.5s retry delay, retry-on-empty), an interview mode (max 10 questions), and background-job limits (3 sessions/agent, bounded context reads).

### opencode-mem (`opencode-mem.jsonc`) — vector memory plugin

Heaviest piece of memory tooling in either setup, no direct Pi counterpart:

- Local vector DB at `~/.opencode-mem/data`, embeddings via `Xenova/nomic-embed-text-v1` (768-dim, runs locally, no API needed for embedding itself).
- Web UI at `http://localhost:4747` for browsing/managing memories.
- **Auto-capture** (background, non-blocking) requires an external LLM API (OpenAI/Anthropic/Groq — config currently points at `openai-chat` / `gpt-4o-mini`) to summarize conversations into memories.
- Builds a **user profile** over time (preferences, recurring patterns, workflows, skill-level per domain) by analyzing every 10 uncaptured prompts, with confidence decay (30 days) on unreinforced preferences, injected into context (`injectProfile: true`).
- Dedup via similarity threshold (0.90), auto-cleanup after 30 days, sharded storage (50K vectors/shard).

### Custom agents/commands/skills/plugins (`~/.config/opencode/`)

- **Agents** (`agents/`): `cavecrew-builder`, `cavecrew-investigator`, `cavecrew-reviewer` — the caveman subagent trio, same as on the Claude Code side.
- **Commands** (`commands/` + `command/`): `caveman.md`, `caveman-commit.md`, `caveman-compress.md`, `caveman-help.md`, `caveman-review.md`, `caveman-stats.md`, plus `antigravity-quota.md`.
- **Skills** (`skills/`): a superset overlapping heavily with the Claude Code skills list — cloudflare family, durable-objects, agents-sdk, sandbox-sdk, web-perf, turnstile-spin, workers-best-practices — plus OpenCode-specific ones not present on the CC side: `synth-research`, `reflect`, `codemap`, `clonedeps`, `worktrees`, `deepwork`, `simplify`, `cavecrew`, `oh-my-opencode-slim` (self-documenting), and the full caveman-* command set mirrored as skills.
- **Local plugins** (`plugins/`, hand-written, not npm packages): `rtk.ts` (same rtk token-optimization logic as the Claude Code hook, reimplemented against OpenCode's plugin API), `herdr-agent-state.js` (session-state tracking, mirrors the CC hook), `synth-research.ts`, and a `caveman/` plugin directory (`caveman-config.cjs`, `package.json`, `plugin.js`).
- `AGENTS.md` at the OpenCode config root carries the same caveman-mode instructions as the global Claude Code `CLAUDE.md`, wrapped in `<!-- caveman-begin/end -->` markers — the OpenCode equivalent of your global CLAUDE.md.

**Takeaway:** two independent harnesses (CC, OpenCode) currently duplicate most of the same skill library and the same caveman tooling, reimplemented per-harness against each one's own plugin API. OpenCode additionally carries capability CC doesn't have locally: the 7-role multi-model roster and the vector-memory system. Both are meaningfully harder to reproduce on Pi than the shared skill library — see §5.

---

## 4. Pi coding agent — verified overview

Primary sources: [pi.dev](https://pi.dev/), [github.com/earendil-works/pi](https://github.com/earendil-works/pi), [coding-agent README](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md), [quickstart](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/quickstart.md), [extensions doc](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md), [packages doc](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md), [examples dir](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples).

### What it is

Pi is an AI agent **toolkit**, not just a CLI — a monorepo with four packages: `@earendil-works/pi-ai` (unified multi-provider LLM API), `@earendil-works/pi-agent-core` (agent runtime/tool-calling loop), `@earendil-works/pi-coding-agent` (the interactive CLI), `@earendil-works/pi-tui` (terminal UI library).

Built by **Mario Zechner** and contributors at Earendil Inc; `pi.dev` domain donated by exe.dev. In its own words: "Pi is a minimal agent harness. Adapt Pi to your workflows, not the other way around." Core system prompt under 1,000 tokens with only four built-in tools (read, write, edit, bash) — everything else is opt-in via extensions/skills/packages. Multi-provider by design: Anthropic, OpenAI, Google, xAI, Groq, self-hosted, 15+ providers total. MIT-licensed.

### Install

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
# or
curl -fsSL https://pi.dev/install.sh | sh
```

Self-update: `pi update --self`. Published package ships `npm-shrinkwrap.json` to pin transitive dependencies.

### Auth / billing — read this before committing to Pi

`/login` for subscription providers, or an API key env var (e.g. `ANTHROPIC_API_KEY`). **Anthropic has blocked open OAuth for third-party apps**, so Pi cannot draw on a Claude Max/Pro subscription's included credits — Claude models through Pi means separate, metered API billing even if you already pay for Claude Pro/Max. One practitioner source recommends running Pi against GPT or open-weight models instead, for cost reasons. Pi ≠ "same Claude, different wrapper" from a billing standpoint.

### Config & context files

- Global settings: `~/.pi/agent/settings.json`
- Project settings: `.pi/settings.json` (overrides global)
- Global instructions: `~/.pi/agent/AGENTS.md`
- Context instructions auto-load walking up the tree from `AGENTS.md`, `CLAUDE.md`, `SYSTEM.md`, `APPEND_SYSTEM.md` — Pi explicitly reads `CLAUDE.md` too, so existing CLAUDE.md content is picked up without translation.

### Sessions (memory/context persistence — the honest limit)

Sessions autosave as tree-structured JSONL (`id`/`parentId` per entry) in `~/.pi/agent/sessions/`. `/tree` navigates branches; `pi -c` continues last session, `pi -r` browses, `pi --session <path|id>` opens a specific one. Automatic compaction summarizes older messages near the context limit while preserving full history in the JSONL file.

**This is session continuity, not indexed cross-session memory.** Nothing in Pi is equivalent to claude-mem's searchable observation database or opencode-mem's vector-similarity store. That needs a custom extension against a local vector/SQLite store, or an external MCP memory server bridged in once MCP works.

### MCP — the biggest structural gap

**No native MCP client.** Deliberate design choice — one source cites the project's own stated reasoning as avoiding "7-14K token[s]" of MCP protocol overhead per session. Official guidance: "build CLI tools with READMEs" (wrap as Skills) or "build an extension that adds MCP support."

Two **third-party, unofficial** extensions fill this gap, and they are not the same project:

1. `eliemessiecode/pi-mcp` — installs to `~/.pi/agent/extensions/pi-mcp/`; config at `~/.pi/agent/mcp/servers.json` (global) / `.pi/mcp/servers.json` (project), auto-reconnects on startup, converts JSON-Schema tool params to TypeBox.
2. `0xKobold/pi-mcp` — different author, **different config path** (`~/.0xkobold/mcp.json`), 4 transports (stdio/SSE/StreamableHTTP/WebSocket), can import Claude Desktop MCP configs, allow/denylist filtering.

Open GitHub issue [#563](https://github.com/earendil-works/pi/issues/563) (filed by maintainer badlogic, 2026-01-08) proposes an official MCP extension example with a `/mcp` UI — closed with no shipped PR as of this research. **Official native MCP support does not exist yet**; both community bridges above conflict in config format, test before committing to one. Tool-naming convention once bridged: `mcp_<server-name>_<toolname>`.

### Sub-agents — also a gap, but Pi has the primitives for it

**No native sub-agent / Plan Mode.** Official guidance: "Spawn pi instances via tmux, or build your own with extensions, or install a package that does it your way." Pi's own `examples/extensions/` includes a working `subagent` pattern among its custom-tool examples.

### Extensions — how Pi is actually extended

```ts
export default function (pi: ExtensionAPI) {
  pi.registerTool({ name: "deploy" /* ... */ });
  pi.registerCommand("stats", {/* ... */});
  pi.on("tool_call", async (event, ctx) => {
    /* ... */
  });
}
```

- Auto-discovered from `~/.pi/agent/extensions/*.ts` (global) and `.pi/extensions/*.ts` (project-local, loads only after the project is explicitly trusted).
- Test locally before installing globally: `pi -e ./my-extension.ts`.
- 25+ documented lifecycle hooks — richer than OpenCode's plugin system per one comparison source, including input interception, per-turn system-prompt injection (`before_agent_start`), token-level message streaming, direct context-window access for filtering/pruning messages.
- No permission system by design: "Extensions run with your full system permissions and can execute arbitrary code. Only install from sources you trust." Sandboxing options if wanted: Gondolin extension (micro-VM), plain Docker, OpenShell (policy-controlled sandbox).
- Custom tools via `pi.registerTool()` **must** truncate their own output — 50KB or 2000 lines, whichever hits first.
- `examples/extensions/` has 50–80+ real example files: lifecycle/safety hooks (`permission-gate.ts`, `confirm-destructive.ts`, `protected-paths.ts`, `dirty-repo-guard.ts`), custom tools (`todo.ts`, `question.ts`, `subagent/`, `truncated-tool.ts`), commands, custom TUI (`custom-footer.ts`, `custom-header.ts`, overlays, minigames), git integration (`git-checkpoint.ts`, `auto-commit-on-exit.ts`), system-prompt modification (`system-prompt-header.ts`, `prompt-customizer.ts`, `custom-compaction.ts`), external integrations (`ssh.ts`, `file-trigger.ts`, `mac-system-theme.ts`), custom model providers.
- Separate `examples/sdk/` for programmatic embedding via a `createAgentSession()` API.

### Skills and Packages

- **Skills** are `SKILL.md` folders — same convention Claude Code uses.
- **Pi Packages** bundle extensions + skills + prompt templates + themes, declared under a `"pi"` key in `package.json` with glob paths. Install: `pi install npm:@foo/bar@1.0.0` (`-l` for project scope). Without a manifest, Pi auto-discovers `extensions/`, `skills/`, `prompts/`, `themes/` conventional dirs.
- Packages run with full system access, same caveat as extensions.

### Practical/ecosystem notes

- Terminal-only, no desktop app (unlike CC and OpenCode-beta).
- Much smaller community than OpenCode: ~8.9K GitHub stars, solo maintainer + approved contributors, vs. OpenCode's 104K stars / 735 contributors.
- Architected as a "primitives harness" with an RPC mode for subprocess embedding — a toolkit for building your own agent product, not a turnkey one.
- Independent benchmarking cited: the _same underlying model_ can show a 16–40 percentage point swing in coding-task performance purely depending on harness — relevant when judging "will Pi feel as capable as Claude Code."

---

## 5. Capability mapping — CC/OpenCode → Pi

Legend: 🟢 native/direct port · 🟡 rebuildable (Pi has the primitive, you write the glue) · 🔴 real gap

| Your capability                                                                                            | Source               | Pi status        | Notes                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------- | -------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SKILL.md` skills                                                                                          | CC + OpenCode        | 🟢               | Pi natively loads `SKILL.md` folders — same convention, copy the folders in.                                                                                                                             |
| caveman communication-mode skill                                                                           | CC + OpenCode        | 🟢               | It's just a SKILL.md; ports as-is.                                                                                                                                                                       |
| Global instructions (CLAUDE.md/AGENTS.md)                                                                  | CC + OpenCode        | 🟢               | Pi auto-loads all of these, plus a global `~/.pi/agent/AGENTS.md`.                                                                                                                                       |
| claude-hud statusline                                                                                      | CC                   | 🟡               | No `statusLine` key in Pi. Achievable via custom TUI extension (`custom-footer.ts`/`custom-header.ts` examples).                                                                                         |
| rtk PreToolUse hook                                                                                        | CC + OpenCode        | 🟡               | No hooks block in Pi, but `tool_call` lifecycle event gives full interception. Third reimplementation after CC hook + OpenCode plugin.                                                                   |
| Custom subagents                                                                                           | CC + OpenCode        | 🟡               | No native Pi sub-agent primitive. Pi's own `subagent` example pattern, or tmux-spawned `pi` processes. Biggest day-to-day behavioral gap.                                                                |
| oh-my-opencode-slim 7-role roster                                                                          | OpenCode             | 🟡               | No native equivalent; Pi's multi-provider support makes per-role model pinning technically feasible, but it's a full custom-extension rebuild.                                                           |
| MCP servers (context7, serena, filesystem, headroom, codegraph, chrome-devtools, fff, sequential-thinking) | CC + OpenCode        | 🔴→🟡            | No native MCP client. Two competing, non-interoperable third-party bridges exist. Riskiest single dependency in the migration.                                                                           |
| claude-mem persistent/searchable memory                                                                    | CC                   | 🔴               | Session JSONL + branching + compaction ≠ indexed cross-session memory.                                                                                                                                   |
| opencode-mem vector memory + profiling + web UI                                                            | OpenCode             | 🔴               | Heaviest capability with zero Pi counterpart. Simpler fallback: reuse the plain `@modelcontextprotocol/server-memory` server via a Pi MCP bridge once working — far less than opencode-mem's full stack. |
| Custom local plugins (rtk.ts, herdr-agent-state, synth-research)                                           | OpenCode             | 🟡               | OpenCode's plugin API ≠ Pi's `ExtensionAPI`, but both are TS event/tool systems — same rewrite effort as the CC hook migration.                                                                          |
| OpenCode-only skills (synth-research, reflect, codemap, clonedeps, worktrees, deepwork, simplify)          | OpenCode             | 🟢 (if SKILL.md) | Port directly if standard `SKILL.md` format.                                                                                                                                                             |
| Slash-commands (caveman-commit.md etc.)                                                                    | CC + OpenCode        | 🟡               | Pi's closest native match is its `prompts/` auto-discovery dir, or `pi.registerCommand()` in an extension.                                                                                               |
| Desktop app                                                                                                | CC + OpenCode (beta) | 🔴               | Pi is terminal-only.                                                                                                                                                                                     |
| Claude subscription billing (Max/Pro)                                                                      | CC                   | 🔴               | Anthropic blocks 3rd-party OAuth — separate API billing required through Pi.                                                                                                                             |

Everything 🟢 is a "just copy the files" port. Everything 🟡 means Pi has the underlying mechanism but _you_ write the glue — budget real time. Everything 🔴 is a hard no or a dependency on unofficial community code with no guaranteed maintenance.

---

## 6. Migration / setup guide

Treat this as a side-by-side trial, not a cutover. Steps assume macOS.

**1. Install Pi**

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
# or: curl -fsSL https://pi.dev/install.sh | sh
pi --version
```

**2. Decide your billing path first.** Pi cannot draw on a Claude Max/Pro subscription. Either pay for Anthropic API access separately, or run Pi primarily against GPT/open-weight/OpenRouter models (you already have OpenRouter + DeepSeek pinning set up on the OpenCode side — carries over directly, Pi is multi-provider). Auth via `/login` or an API-key env var.

**3. Port your global instructions.**

```bash
mkdir -p ~/.pi/agent
cp ~/.claude/CLAUDE.md ~/.pi/agent/AGENTS.md
```

Caveman-mode instructions (already duplicated in CC's CLAUDE.md and OpenCode's AGENTS.md) can go here as a third copy, or better — port as a Skill instead so it's not baked into every session's system prompt.

**4. Port your skills.**

```bash
mkdir -p ~/.pi/agent/skills
cp -r ~/.claude/skills/cloudflare ~/.pi/agent/skills/
cp -r ~/.claude/skills/wrangler ~/.pi/agent/skills/
# ...repeat for the rest; also pull OpenCode-only ones:
cp -r ~/.config/opencode/skills/synth-research ~/.pi/agent/skills/
cp -r ~/.config/opencode/skills/codemap ~/.pi/agent/skills/
```

No format translation needed. De-dupe skills that exist identically in both CC and OpenCode trees.

**5. Get MCP working (highest-risk step).** Pick **one** third-party bridge and test it before building on top:

```bash
# Option A
npm install -g @eliemessiecode/pi-mcp
# config at ~/.pi/agent/mcp/servers.json (global) or .pi/mcp/servers.json (project)

# Option B (different author, different config path — don't mix)
# github.com/0xKobold/pi-mcp — config at ~/.0xkobold/mcp.json
```

Re-declare your current servers in whichever config format the chosen bridge expects. Verify each connects and its tools show up (`mcp_<server-name>_<toolname>`) before relying on it — unofficial community code, treat as unstable until proven. Fallback: wrap rarely-used tools as Skills instead — Pi's own official suggestion for the no-MCP case.

**6. Rebuild sub-agents.** tmux-spawned `pi` instances for genuinely independent work (closer to current cavecrew usage); extension-based subagent tool (start from `examples/extensions/subagent/`) for tighter in-session delegation. Decide per-agent, not 1:1 — some of your 10 custom CC subagents might really just be Skills.

**7. Rebuild the rtk hook.** See §7 for the worked example — recommended first extension, since the logic already exists twice (CC hook + OpenCode plugin) and this is the fastest way to learn `ExtensionAPI` on familiar ground.

**8. Statusline.** No `statusLine` key. Build a minimal extension from the `custom-footer.ts` example for claude-hud parity.

**9. Accept these as gaps initially.** Don't try to rebuild claude-mem/opencode-mem or the 7-role oh-my-opencode-slim roster on day one — both are substantial rebuilds, don't block the rest of the migration on them.

**10. Verify before dropping CC/OpenCode.** Run both in parallel on real tasks for at least a week or two — the cited 16–40 percentage-point harness-dependent performance swing is a real risk factor.

---

## 7. Writing Pi extensions

Source: [extensions.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md), [examples/extensions](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples).

### The shape

```ts
export default function (pi: ExtensionAPI) {
  pi.registerTool({ name: "deploy" /* schema, handler */ });
  pi.registerCommand("stats", {/* handler */});
  pi.on("tool_call", async (event, ctx) => {
    /* ... */
  });
}
```

Three things it can do: register **tools** (callable by the LLM), register **commands** (user-invoked), subscribe to **lifecycle events** — plus full TUI access for custom UI.

### Where extensions live

- Global: `~/.pi/agent/extensions/*.ts` — auto-discovered on startup.
- Project-local: `.pi/extensions/*.ts` — auto-discovered, only after the project is explicitly trusted.
- Test before global install: `pi -e ./my-extension.ts`.

### Rules that aren't optional

- **Truncate tool output** — 50KB or 2000 lines, whichever hits first. Pi won't do this for you.
- **No sandboxing** — extensions run with your full user permissions and can execute arbitrary code. Isolation (Gondolin/Docker/OpenShell) is a separate concern.

### Worked example: porting the rtk hook

You have this logic twice already — a CC `PreToolUse` hook (`rtk hook claude`, matches `Bash`) and an OpenCode plugin (`~/.config/opencode/plugins/rtk.ts`). Fastest port, good first extension:

```ts
// ~/.pi/agent/extensions/rtk.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    if (event.tool !== "bash") return; // only intercept bash calls

    const originalCommand = event.args.command as string;

    // rtk rewrites the command for token-optimized execution;
    // mirror what `rtk hook claude` does for the CC PreToolUse hook.
    const { stdout } = await run("rtk", ["hook", "pi", "--command", originalCommand]);
    const rewritten = stdout.trim();

    if (rewritten && rewritten !== originalCommand) {
      event.args.command = rewritten;
    }
  });
}
```

Notes: `rtk hook pi` above is illustrative — verify rtk's actual CLI surface (`rtk --help`) before assuming a `pi` subcommand exists; it was built against CC/OpenCode's hook shapes specifically, may need `rtk proxy <cmd>` instead. Unlike CC's hook (blocks via exit code 2), Pi's `tool_call` model is about interception/rewriting — check whether it also supports outright cancellation for hooks that need a hard block. Test with `pi -e` before global auto-load.

### Building a subagent-pattern extension

Start from Pi's own reference implementation — `examples/extensions/subagent/` (part of the custom-tools example group alongside `todo.ts`, `question.ts`, `truncated-tool.ts`) — rather than writing from scratch. Also worth reading directly for this: `can1357/oh-my-pi`'s subagent spawning implementation (see §8) — a working, more fully-featured reference built specifically to fill this gap.

### Pi Packages — bundling and sharing what you build

```json
// package.json
{
  "name": "@jarod/pi-tools",
  "pi": {
    "extensions": ["./extensions/*.ts"],
    "skills": ["./skills"],
    "prompts": ["./prompts/*.md"]
  }
}
```

Install locally: `pi install ./path/to/pi-tools -l` (project scope, writes `.pi/settings.json`) or globally without `-l`. A manifest is optional if you follow the conventional `extensions/`/`skills/`/`prompts/`/`themes/` directory layout — Pi auto-discovers it.

---

## 8. Feature survey: what to steal from other coding agents

Survey of Claude Code, OpenCode, Crush, Cline, Aider (Codex/Gemini CLI omitted — no claims survived verification this round) for distinctive features worth reimplementing as Pi extensions, one at a time.

### Verification note — does the project even exist

- **Oh-my-Pi** — confirmed real: `github.com/can1357/oh-my-pi`, a fork of Pi with 32 built-in tools vs. Pi's minimal 4.
- **pi-rewind** — confirmed real: `github.com/arpagon/pi-rewind`, checkpoint/rewind extension for Pi, listed on pi.dev/packages and npm.
- **oh-my-openagent** — **now confirmed real** (correction from this round): `github.com/code-yeongyu/oh-my-openagent` ("OMO"), a heavyweight opencode harness (discipline agents Sisyphus/Hephaestus/Prometheus, IntentGate, hash-anchored edits, Team Mode, Ralph Loop, todo enforcers). Surfaced via §9's senpi, which is explicitly "a light OMO as a single pi binary." **little-coder, LemonHarness** — still not found under those names.
- **"Kline"** — almost certainly a misspelling of **Cline** (`github.com/cline/cline`, VS Code extension). Verified real, used below.
- **Codex (OpenAI)** and **Gemini CLI (Google)** — real, well-known, but no primary-source claims survived this round's adversarial verification. Omitted rather than filled from unverified general knowledge — treat as "not covered," not "nothing distinctive exists."

### Claude Code

Subagents run in their own isolated context window with a custom system prompt, restricted tool access, and independent permissions. Configured via YAML frontmatter (`.claude/agents/`): `name`, `description`, `tools`, `disallowedTools`, `model`, `permissionMode`, `maxTurns`, `skills`, `mcpServers`, `hooks`, `memory`, `background`, `effort`, `isolation`, `color`, `initialPrompt`. Delegates to a subagent automatically when a task matches its `description`.

### OpenCode (beyond what §3 already covers)

- **75+ LLM providers via Models.dev** — a single unified provider registry rather than hand-rolled per-provider glue.
- **Multi-session**: multiple independent agent sessions in parallel on the same project, own context each, no shared state unless files overlap.
- The original Go-based `opencode-ai/opencode` is now **archived**; that lineage continued as **Crush** (Charm + original author), while a separate TypeScript project kept the "OpenCode" name under SST (`opencode.ai`) — two different codebases despite the shared name history.

### Crush (Charm)

Direct continuation of the original Go-based opencode-ai project. No further Crush-specific distinctive features survived verification beyond the lineage fact above.

### Cline (VS Code extension)

- **Automatic checkpointing after every tool use** (edit or command), stored in a **shadow Git repository** separate from the project's real history — every step snapshotted without polluting the actual commit log.
- **Three distinct restore modes**: _Restore Files_ (reverts code, keeps conversation), _Restore Task Only_ (deletes later messages, leaves files), _Restore Files & Task_ (resets both).

### Aider

- **Repo map**: auto-generated map of the whole repo's most important classes/functions with types/call signatures, sent proactively every request, subject to a token budget.
- **Graph-ranked selection**: PageRank-style ranking over a file dependency graph (nodes=files, edges=shared-dependency references) picks which identifiers survive the token budget.
- **Tree-sitter-based parsing** (originally `py-tree-sitter-languages`, reportedly since migrated to `tree-sitter-language-pack`) extracts definitions feeding the map.

### Pi ecosystem prior art (already-built Pi extensions — read these directly, don't reverse-engineer)

**oh-my-pi** (`can1357/oh-my-pi`) — 32-tool "batteries included" fork of Pi:

- **Hash-anchored edits ("Hashline")** — model references content-hash anchors instead of retyping exact lines, cutting edit-token spend and avoiding whitespace/string-not-found retry loops.
- **LSP integration** — ~14 operations including rename that correctly propagates through `workspace/willRenameFiles` so imports/re-exports update.
- **ast-grep structural editing with preview-before-apply** — `ast_edit` tool stages structural rewrites (50+ tree-sitter grammars), requires explicit `resolve` before atomic apply.
- **Subagent spawning for parallel task distribution** — built specifically because base Pi has none; isolated worktrees, specialized roles (reviewer/architect/scout).

**pi-rewind** (`arpagon/pi-rewind`) — checkpoint/rewind extension, also a working example of Pi's hook surface:

- **Git-based checkpointing** — one snapshot per turn after write/edit/bash ops, stored as git refs, survives restarts.
- **Smart dedup** — skips a checkpoint when the working tree is unchanged (read-only bash doesn't trigger one).
- **`/rewind` command** — checkpoint browser → diff preview → restore, plus `Esc+Esc` for quick files-only rewind, plus a **redo stack** for multi-level undo.
- Hooks into: tool execution handlers (write/edit/bash), navigation events (`/fork`, `/tree`), session lifecycle (startup resume, auto-prune), context API (`ctx.compact()` for "summarize from here").

### Pi's actual extension API surface (grounding for the buildability calls below)

- Extensions load via **jiti** (no compile step), default export `(pi: ExtensionAPI) => ...`, sync or async.
- Hook categories: **session** (`session_start`, `session_shutdown`, `session_before_switch`, `session_before_fork`, `session_before_compact`), **agent** (`before_agent_start`, `agent_start`, `agent_end`, `turn_start`, `turn_end`), **tool** (`tool_call` [blockable], `tool_execution_start/update/end`, `tool_result` [modifiable]), **context** (`context` — modify messages before the LLM call — plus `before_provider_headers`, `before_provider_request`, `after_provider_response`), **input** (intercept/transform user messages).
- Custom tools: `pi.registerTool()` with Typebox schemas, optional custom TUI rendering (`renderCall`/`renderResult`), can short-circuit the agent loop via `terminate: true` from `execute()`.
- **No native MCP, no native subagents** by deliberate design — Pi's own docs point extension authors at building these themselves (tmux-spawned instances, custom IPC).

### Consolidated buildable feature backlog

One stone at a time, roughly prioritized:

1. **Shadow-repo checkpoint-per-tool-call** — Cline (prior art: pi-rewind) — snapshot the working tree after every write/edit/bash into a separate shadow git repo. — **Pi extension** (pi-rewind already does most of this; fork/extend).
2. **Three-mode restore UX** (files-only / conversation-only / both) — Cline — `/restore-files`, `/restore-task`, `/restore-both` commands. — **Pi extension** (pi-rewind's redo-stack + `/rewind` is close already).
3. **Repo map with types/signatures, sent every turn** — Aider — inject a compact map via the `context` hook before each LLM call. — **Pi extension** (needs a parser, see #4/#5).
4. **Tree-sitter-based definition extraction** — Aider — parse source into ASTs to extract definitions per file. — **Pi extension** (Node tree-sitter bindings exist, local CPU cost, no backend needed).
5. **PageRank-style graph ranking for the repo map's token budget** — Aider — rank a file-dependency graph to select what fits. — **Pi extension** (pure algorithm on top of #4's output).
6. **Hash-anchored edit tool ("Hashline")** — oh-my-pi — content-hash anchors instead of exact-line matching. — **Pi extension** (`registerTool`, direct reimplementation of a proven pattern).
7. **ast-grep structural edit tool with stage/preview/resolve** — oh-my-pi — propose structural rewrites, preview diff, explicit resolve/apply step. — **Pi extension** (`registerTool` + `renderResult` + two-phase call pattern).
8. **LSP-backed rename that updates imports/re-exports** — oh-my-pi — wrap `workspace/willRenameFiles`-style LSP calls. — **Pi extension** (spawn/talk to a language server directly, no MCP needed).
9. **Multi-agent subagent spawning via child Pi processes** — oh-my-pi, Claude Code (conceptually) — parallel Pi instances via tmux/child_process, aggregate results. — **Pi extension** (Pi's docs endorse this pattern; oh-my-pi is a working reference).
10. **Per-subagent restricted tool/permission config** — Claude Code — mirror CC's `tools`/`disallowedTools`/`permissionMode` frontmatter model for spawned subagents. — **Pi extension**, more implementation work than #9 (no built-in permission-mode primitive to lean on).
11. **Multi-session / parallel agents on same project** — OpenCode — concurrent Pi sessions against the same working directory, independent state unless files overlap. — **Pi extension** (process-orchestration on top of `session_before_switch`/`session_before_fork`).
12. **Unified multi-provider model registry (Models.dev-style)** — OpenCode — single config surface for 75+ providers. — **Pi extension, partial** — the wrapper is buildable, but onboarding/maintaining 75+ providers is a large ongoing project, **not a good first stone**.
13. **`/fork`/`/tree`-aware checkpoint prompts** — pi-rewind (prior art) — hook `session_before_fork` to offer a checkpoint prompt on branch. — **Pi extension** (direct use of a documented hook).
14. **Context-compaction-integrated "summarize from here"** — pi-rewind (prior art) — hook `session_before_compact`/`ctx.compact()` tied to the checkpoint timeline. — **Pi extension**.

**Not feasible as a pure Pi extension:**

- Cline's in-editor diff/webview UI — needs a full IDE (VS Code extension host); Pi's terminal TUI can't render it.
- Native MCP protocol support baked into Pi _core_ — deliberately out of scope by design; individual extensions can add MCP client behavior for their own tools, but "native" isn't a gap a single extension fills.
- Hosted/cloud multi-provider routing infra — a thin client wrapper is fine as an extension, but operating the routing/normalization service itself is backend infrastructure, not an extension.

### Caveats

- Codex and Gemini CLI sections are absent because no verified claims survived this round — needs a dedicated follow-up pass against their primary docs.
- Crush's own distinctive features (beyond lineage) didn't surface verified claims this pass.
- Aider's exact tree-sitter module name may be stale (`py-tree-sitter-languages` → reportedly `tree-sitter-language-pack`) — a currency caveat, not a correctness one.
- oh-my-pi and pi-rewind are best read as reference implementations for backlog items 1–2, 6–9, 13–14 — their source already demonstrates the real hook surface working end to end.
- "oh-my-openagent", "little-coder", "LemonHarness" — not found. Could be obscure/private/unlisted projects, misremembered names, or don't exist under those names. No features invented for them.

### Open questions

- Codex's sandboxing/approval model in detail — anything novel relative to Pi's existing permission hooks?
- Gemini CLI's context-management/caching strategy, given Gemini's large context windows — worth mining?
- Is there a real project behind "little-coder"/"LemonHarness" under a different name, or private/unlisted? (oh-my-openagent resolved — see §9.)
- For backlog item #10, what's the minimum viable Pi-core primitive (if any) that would make per-subagent permission scoping clean, versus pure extension-side enforcement? — **partly answered in §9**: senpi's `permission-system` builtin is a full opencode-style port and a directly portable reference.

---

## 9. Round 3: senpi, pi-claude-auth, oh-my-pi Grok OAuth

Three projects examined by cloning + reading source (not just READMEs). All three are **real, verified, source-read**. Ranked by relevance to _my_ actual setup (Claude Code subscription, DeepSeek/OpenRouter routing via `cco`, a large CC skill/hook library, the `/goal` + herdr workflow).

### 9.1 `pi-claude-auth` — Claude Code subscription billing inside Pi (highest-value, install-not-build)

`github.com/pankajudhas81/pi-claude-auth` · npm `@pankajudhas81/pi-claude-auth` · ~1,800 LOC incl. tests, TypeScript, MIT. **This is already a Pi extension** — `pi install npm:@pankajudhas81/pi-claude-auth`, no rebuild.

Directly closes the **auth/billing gap flagged in §4**: use the existing Claude Pro/Max subscription from Pi with **zero separate login**, instead of paying per-token API credits (my current `cc`/`cco` routes around this via OpenRouter → DeepSeek; this routes to the real Claude subscription).

How it works (verified against `src/`):

- **Credential sourcing** (`keychain.ts`, `credentials.ts`): reads Claude Code OAuth tokens from the macOS Keychain (`Claude Code-credentials*`, all entries → multi-account) or `~/.claude/.credentials.json` fallback. Injects them into Pi's **live `AuthStorage`** on `session_start` (writing `auth.json` alone is too late — Pi builds AuthStorage before extensions load, and an `ANTHROPIC_API_KEY` env var would shadow it).
- **Multi-account**: detects every Keychain account, `/login` picker labeled by tier (Pro/Max), persists the pick to `~/.pi/agent/claude-account-source.txt`.
- **Direct OAuth refresh** (`refreshToken` in the provider `oauth` config): refreshes against Anthropic's OAuth endpoint (**zero LLM tokens**), CLI-fallback to `claude`, and writes rotated tokens **back** to Keychain/file so Claude Code and Pi stay in sync. 5-minute background re-sync.
- **The clever/grey-area bit — billing-header signing** (`signing.ts`, `transforms.ts`, hooked on `before_provider_request`): Pi sends a bare `claude-cli/<ver>` user-agent; Anthropic's plan-billing validation wants the full `claude-cli/<ver> (external, sdk-cli)` UA **plus** an `x-anthropic-billing-header` system block containing `cc_version=<v>.<3-char-suffix>`, `cc_entrypoint`, and `cch=<sha256(first-user-msg)[:5]>`. Without it, requests bill as pay-as-you-go / "extra usage" instead of the subscription. It also **relocates Pi's own system prompt into the first user message**, because a third-party system prompt alongside the Claude Code identity block triggers a 400 "out of extra usage" rejection.

Verdict: **adopt (install), don't rebuild.** Two real caveats before leaning on it: (1) the billing-header signing spoofs the Claude Code client identity to claim subscription billing — grey-area vs. Anthropic ToS, use with eyes open; (2) it's **version-pinned** (`CC_VERSION = "2.1.160"`, override via `ANTHROPIC_CLI_VERSION`) and brittle to Claude Code updates that change the billing scheme. The credential-sourcing + `registerProvider({ oauth })` half is clean and reusable regardless; the signing half is the fragile part.

### 9.2 `senpi` — an opinionated pi-mono fork = a menu of builtin-extension patterns to steal

`github.com/code-yeongyu/senpi` — a rebranded, "light OMO" fork of `badlogic/pi-mono` (the same upstream Pi lineage). It powers Sisyphus Labs' "Dori" assistant. Not something to adopt wholesale (it's a whole fork with its own branding/rebase discipline), but its **builtin extensions are individually portable** and several map straight onto §8's backlog. Fork strategy is disciplined (every core change tracked in per-dir `changes.md`), so each builtin is readable in isolation.

Highest-relevance builtins for my setup:

| senpi builtin                                                                                                  | What it does                                                                                                                                                                                                             | Why it matters to me                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`hooks`** (`.../builtin/hooks/`)                                                                             | Claude Code **hook / command / skill compatibility layer** — dispatcher + lifecycle-adapter that runs CC-style hooks, slash-commands, and skills under Pi.                                                               | **Biggest migration lever.** I have a large CC skill/hook library (caveman, rtk, claude-mem, etc.). This is the bridge that lets it run under Pi instead of being rewritten. |
| **`compaction`**                                                                                               | Adaptive-threshold context management: speculative + emergency compaction, degradation monitor, circuit breaker, restoration tracker, tool-result truncation, todo-bridging.                                             | §4 flagged Pi's session/context management as a hard limit. This is the meatiest fill.                                                                                       |
| **`prompt-preset`**                                                                                            | Per-model-family system-prompt presets (gpt-5.x / claude-opus-4.{5,6,7} / kimi-k2.6), layered on the dynamic prompt.                                                                                                     | I run multiple model families (Opus, DeepSeek via OpenRouter). Per-model tuning is directly useful.                                                                          |
| **`permission-system`**                                                                                        | Full opencode-style allow/deny port: rules, JSONL storage, TUI prompts, parser-aware patterns (bash arity, file globs, `apply_patch` body paths), non-interactive fallback.                                              | **Answers §8 backlog #10's open question** — the missing per-subagent permission primitive, as a portable reference.                                                         |
| **`goal`**                                                                                                     | Persistent goal tracking, TUI footer state, continuation prompts.                                                                                                                                                        | Mirrors the `/goal` workflow I just used (Stop-hook-until-condition). Native version for Pi.                                                                                 |
| **`todotools`** (`todowrite`/`todoread`) + continuation loop                                                   | Branch-aware todo persistence, sidebar widget, and a loop that **re-engages idle agents**.                                                                                                                               | Anti-stall / long-task discipline.                                                                                                                                           |
| **`tool-call-middleware`** (core, `packages/ai`)                                                               | XML / Hermes / YAML+XML text-tool protocols for models **without native function calling**.                                                                                                                              | DeepSeek/OpenRouter models sometimes lack clean native tool-calling — this is the shim.                                                                                      |
| **`dynamic-prompt`** (core)                                                                                    | Adaptive system-prompt builder: identity → **forced intent gate** (state intent before tool use) → exploration discipline → parallel-tool guidance → verification tiers → categorized tool reference → policies → style. | The "IntentGate" pattern; a structured alternative to a static prompt.                                                                                                       |
| **`rules`** / **`nested-agents-md`**                                                                           | Auto-inject `.claude/rules`, `.cursor/rules`, `.github/instructions`, `AGENTS.md`, `CLAUDE.md`; inject nearby `AGENTS.md` when reading nested dirs.                                                                      | Context injection from files I already keep.                                                                                                                                 |
| **`gpt-apply-patch`** / **`bash-timeout`** / **`tool-pair-guard`**                                             | Codex freeform `apply_patch` (Lark grammar) for GPT models; default+max bash timeouts + prompt policy; strips orphan `tool_result` blocks for compaction safety.                                                         | Correctness/robustness primitives.                                                                                                                                           |
| **`tps`** / **`history-search`** (`/history`) / **`session-observer`** (`/sessions`) / **`prompt-url-widget`** | Tokens/sec per turn; cross-session prompt-history overlay; peek prior session transcripts; detect GH PR/issue URL in a prompt → auto-name the session via `gh`.                                                          | Quality-of-life TUI extras.                                                                                                                                                  |

**Install-not-build discovery:** the author maintains the whole ecosystem as standalone `code-yeongyu/pi-*` repos, several of which **supersede §8 build items** — they already exist as installable Pi extensions:

- `pi-lsp-client` — LSP rename/goto/refs/diagnostics + `/lsp` inspector → **supersedes backlog #8** (LSP-rename).
- `pi-ast-grep` — AST-grep across 25 languages, auto-downloads `sg` → **supersedes backlog #7** (ast-grep structural edit).
- `pi-goal`, `pi-rules`, `pi-webfetch`, `pi-websearch`, `pi-comment-checker`, `pi-nested-agents-md`, `pi-apply-patch`, `pi-bash-timeout`, `pi-todotools` — the builtins above, each installable on stock Pi via `pi install git:github.com/code-yeongyu/<repo>`.

Also worth a look for my own extension-building: senpi ships a **`senpi-qa` skill** that drives the real CLI in an isolated sandbox across four channels (remote RPC JSONL, TUI via node-pty/tmux, a mock-model-server loop for zero-token deterministic runs, CLI smoke) — a good template for testing Pi extensions I write.

### 9.3 oh-my-pi Grok OAuth — subscription auth for xAI Grok

`github.com/can1357/oh-my-pi` → `packages/ai/src/registry/oauth/xai-oauth.ts` (~430 LOC). Confirmed in code (the "Grok OAuth" I remembered), plus active issues (#4945, #4859, #4889, #5065) tracking Grok-4.5 + the subscription-quota angle.

What it is: an **RFC 8628 device-authorization** OAuth flow for xAI Grok, adapted from `NousResearch/hermes-agent` (MIT). Concretely:

- OIDC discovery at `auth.x.ai/.well-known/openid-configuration`, with the token endpoint **host-pinned** to `x.ai` / `*.x.ai` over HTTPS (`validateXAIEndpoint`) — the endpoint receives every future refresh token, so it's validated hard.
- Hardcoded `client_id`, scope `openid profile email offline_access grok-cli:access api:access`; device-code POST → open `verification_uri_complete` + show `user_code` → poll the token endpoint (`authorization_pending`/`slow_down` handling) until approval.
- JWT `exp` expiry check with a 5-min client skew; `refresh_token` grant re-runs discovery and re-validates before sending the stored (rotating) refresh token.
- **The subscription angle** (issue #4945): the point is to bill against the **Grok Build subscription quota** rather than API credits — the exact same "use the subscription, not pay-as-you-go" theme as §9.1's Claude billing. Grok Build quota reportedly lasts longer than API quota.

Buildable for Pi: **yes, as an extension** — `pi-claude-auth` (§9.1) already proves Pi's `registerProvider({ oauth: { login, refreshToken, getApiKey } })` surface is exactly what a device-code provider needs. `xai-oauth.ts` is a near-portable reference; it only leans on a generic device-code poll helper (`pollOAuthDeviceCodeFlow`) and an error type, both trivially replaceable.

### 9.4 New buildable backlog (continues §8's numbering)

Prioritized for my setup:

15. **Claude Code subscription auth** — pi-claude-auth — **install `@pankajudhas81/pi-claude-auth`, don't build.** Biggest immediate win; heed the ToS + version-pinning caveats (§9.1).
16. **CC hook/command/skill compatibility layer** — senpi `hooks` builtin — port it so my existing Claude Code skill/hook library runs under Pi unchanged. **Highest-leverage migration item after auth.**
17. **Grok subscription OAuth provider** — oh-my-pi `xai-oauth.ts` — port the device-code flow via `registerProvider({ oauth })` to use a Grok Build subscription instead of API credits. **Pi extension** (pi-claude-auth is the working template).
18. **Adaptive compaction pipeline** — senpi `compaction` — speculative/emergency compaction + restoration tracker; fills §4's context-management gap. **Pi extension.**
19. **Per-model prompt presets** — senpi `prompt-preset` — per-family system prompts (Opus vs DeepSeek). **Pi extension.**
20. **opencode-style permission system** — senpi `permission-system` — rules/JSONL/TUI/parser-aware; this is §8 #10's missing primitive. **Pi extension.**
21. **Native goal tracking + continuation loop** — senpi `goal` / `pi-goal` — Pi-native version of the `/goal` Stop-until-condition workflow. **Install or port.**
22. **Text-tool middleware for non-function-calling models** — senpi `tool-call-middleware` — XML/Hermes shims for DeepSeek/OpenRouter models. **Pi core-level port** (more invasive).
23. **Supersede backlog #7 and #8 with installs** — `pi install git:github.com/code-yeongyu/pi-ast-grep` and `.../pi-lsp-client` already ship those features. Re-scope #7/#8 from "build" to "install + evaluate."
24. **Intent-gate dynamic system prompt** — senpi `dynamic-prompt` — optional; a structured prompt builder with a forced intent gate. **Pi extension** (or just adopt the prompt structure).

### 9.5 Caveats (round 3)

- `pi-claude-auth`'s billing-header signing is a **grey-area ToS** maneuver (spoofs the Claude Code client to claim subscription billing) and is **version-pinned** to a specific Claude Code release — treat the signing half as fragile, the credential-sourcing half as clean.
- **senpi is a fork, not an extension pack** — don't adopt it wholesale (it rebrands to `senpi`, `.senpi/agent`, its own npm package). Mine its individual builtins / the standalone `code-yeongyu/pi-*` repos instead.
- The `code-yeongyu/pi-*` install-not-build items (#23) weren't functionally tested here — verified they exist and are described as installable Pi extensions; evaluate each against stock Pi before committing.
- Grok OAuth `client_id` and scopes are lifted from a working client; xAI could rotate/revoke them. Port defensively.
