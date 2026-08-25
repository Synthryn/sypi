/**
 * Recorded reference tokenizations — the ONLY ground truth the estimator's
 * error bound is measured against. Counts are produced by running real
 * tokenizers over each sample; they are data, never recomputed at runtime.
 *
 * Provenance (regenerate with tooling/tokenizer-calibration/calibrate.mjs):
 *   claude  @anthropic-ai/tokenizer@0.0.4 (Anthropic's published Claude tokenizer)
 *   o200k   gpt-tokenizer@3.4.0 encoding o200k_base
 *   cl100k  gpt-tokenizer@3.4.0 encoding cl100k_base
 *
 * `role` splits the corpus: "fit" samples set the estimator's parameters,
 * "holdout" samples were never used for fitting and are where the published
 * bound is measured. Never move a sample between roles to make a number look
 * better — that silently converts a measured bound into a fitted one.
 *
 * Sample text is REAL INPUT, so it is bound by the same rules as any other
 * tracked content — no tracker ids, no credentials, nothing that would be
 * unacceptable to ship. Ticket-shaped fixtures are useful and welcome; the
 * tracker's own id format is not. Editing any sample's bytes invalidates its
 * recorded counts: rerun the calibration script so the numbers still describe
 * the text beside them, and never hand-edit a count to make a test pass.
 */
import type { TokenizerFamily } from "@synthryn/sypi-ai";

export type SampleRole = "fit" | "holdout";

export interface ReferenceSample {
  readonly id: string;
  readonly role: SampleRole;
  /** Content class, so a regression names the kind of text that drifted. */
  readonly kind: string;
  readonly text: string;
  readonly counts: Readonly<Record<TokenizerFamily, number>>;
}

export const REFERENCE_SAMPLES: readonly ReferenceSample[] = [
  {
    id: "prose-system-prompt",
    role: "fit",
    kind: "prose",
    text: "You are an interactive coding assistant operating inside a terminal. You help the user with software engineering tasks: reading code, editing files, running commands, and explaining what changed. Be concise. Prefer the dedicated file tools over shell commands when one fits. Never guess at a file's contents; read it first. When a task is ambiguous, make the routine judgement call yourself and state the assumption you made rather than stopping to ask.",
    counts: { claude: 87, o200k: 85, cl100k: 85 },
  },
  {
    id: "prose-docs",
    role: "fit",
    kind: "prose",
    text: "Prompt caching keys on an exact prefix match. Evicting or reordering injected content therefore makes every subsequent turn a cache miss, and a budget that trims the prefix to save tokens can cost far more than it saves. Budget at injection time, never by later eviction. The release valve is compaction, which is announced to the user because it deliberately resets the cache.",
    counts: { claude: 76, o200k: 74, cl100k: 75 },
  },
  {
    id: "markdown-readme",
    role: "fit",
    kind: "markdown",
    text: "# sypi-budget\n\nA **preflight** token budget for the sealed prefix.\n\n## Views\n\n- `composition` — per-item accounting of the window\n- `spend` — per-turn cost, folded at user-message boundaries\n- `audit` — the per-server standing token cost\n\n> Note: totals are honest sums of their parts, never rescaled.\n\n| source | tokens | value |\n| ------ | -----: | ----: |\n| system |  1,240 |   100 |\n| tools  | 18,902 |    90 |\n",
    counts: { claude: 128, o200k: 118, cl100k: 117 },
  },
  {
    id: "ts-source-dense",
    role: "fit",
    kind: "code",
    text: "export function rankSources(sources: readonly BudgetSource[], budget: number): FillResult {\n  const ranked = [...sources].toSorted((a, b) => valueDensity(b) - valueDensity(a));\n  const admitted: AdmittedSource[] = [];\n  let spent = 0;\n  for (const source of ranked) {\n    const cost = worstCaseTokens(source.tokens, source.bound);\n    if (source.required) {\n      admitted.push({ source, cost });\n      spent += cost;\n      continue;\n    }\n    if (spent + cost > budget) continue;\n    admitted.push({ source, cost });\n    spent += cost;\n  }\n  return { admitted, spent, budget };\n}",
    counts: { claude: 151, o200k: 142, cl100k: 143 },
  },
  {
    id: "ts-source-types",
    role: "fit",
    kind: "code",
    text: 'export interface PrefixInvalidationEvent {\n  readonly id: InvalidationId;\n  readonly segment: PrefixSegment;\n  readonly trigger: string;\n  readonly avoidable: boolean;\n  readonly surfacedBy: string;\n}\n\nexport type InvalidationId =\n  | "mcp-server-added"\n  | "mcp-server-reconnected"\n  | "mcp-server-removed"\n  | "dynamic-tool-registered"\n  | "reload"\n  | "profile-change"\n  | "model-change"\n  | "compaction";',
    counts: { claude: 117, o200k: 106, cl100k: 106 },
  },
  {
    id: "json-tool-schema",
    role: "fit",
    kind: "json",
    text: '{"name":"read_file","description":"Read a file from the local filesystem.","parameters":{"type":"object","properties":{"file_path":{"type":"string","description":"The absolute path to the file to read"},"offset":{"type":"number","description":"The line number to start reading from"},"limit":{"type":"number","description":"The number of lines to read"}},"required":["file_path"],"additionalProperties":false,"$schema":"https://json-schema.org/draft/2020-12/schema"}}',
    counts: { claude: 109, o200k: 104, cl100k: 101 },
  },
  {
    id: "json-pretty",
    role: "fit",
    kind: "json",
    text: '{\n  "id": "ISSUE-4417",\n  "title": "preflight local tokenizer with stated error bound",\n  "status": "todo",\n  "priority": "high",\n  "tags": ["e8", "budget"],\n  "depends_on": ["ISSUE-4180"],\n  "created_at": "2026-07-28",\n  "estimates": { "tokens": 18902, "bound": 0.12, "worstCase": 21171 }\n}',
    counts: { claude: 108, o200k: 107, cl100k: 107 },
  },
  {
    id: "shell-transcript",
    role: "fit",
    kind: "shell",
    text: "$ npm run check\n> sypi@0.1.0 check\n> npm run build:packages && npm run typecheck && npm run lint\n\nadded 4 packages, and audited 6 packages in 1s\nfound 0 vulnerabilities\n Test Files  71 passed (71)\n      Tests  1284 passed (1284)\n   Duration  38.42s (transform 4.11s, setup 0ms, collect 22.87s)",
    counts: { claude: 96, o200k: 101, cl100k: 101 },
  },
  {
    id: "diff-hunk",
    role: "fit",
    kind: "diff",
    text: '--- a/extensions/sypi-budget/tokenizer.ts\n+++ b/extensions/sypi-budget/tokenizer.ts\n@@ -12,7 +12,9 @@ const CHARS_PER_TOKEN = 4;\n-export function textTokens(text: string): number {\n-  return Math.ceil(text.length / CHARS_PER_TOKEN);\n+export function textTokens(text: string, model: ModelFamily = "generic"): number {\n+  const runs = classifyRuns(text);\n+  return runs.reduce((sum, run) => sum + runTokens(run, RATES[model]), 0);\n }',
    counts: { claude: 141, o200k: 118, cl100k: 115 },
  },
  {
    id: "file-tree",
    role: "fit",
    kind: "paths",
    text: "extensions/sypi-budget/index.ts\nextensions/sypi-budget/tokenizer.ts\nextensions/sypi-budget/calibration.ts\nextensions/sypi-budget/prefix.ts\nextensions/sypi-budget/invalidation.ts\nextensions/sypi-budget/view.ts\nextensions/sypi-budget/test.ts\ncore/paths.ts\ncore/profile.ts\n/Users/dev/Projects/example/packages/coding-agent/src/core/compaction/compaction.ts",
    counts: { claude: 116, o200k: 88, cl100k: 81 },
  },
  {
    id: "log-lines",
    role: "fit",
    kind: "logs",
    text: "2026-07-28T14:02:11.482Z INFO  session.start id=6d5c1f0a-2b7e-4c11-9f3a-0e8a7b21c4d9 model=claude-opus-5\n2026-07-28T14:02:11.903Z DEBUG prefix.seal segments=4 tokens=18902 bound=0.09\n2026-07-28T14:02:12.115Z WARN  prefix.invalidate cause=tool-list-change cost=18902 usd=0.0709\n2026-07-28T14:03:44.007Z INFO  turn.complete input=19340 output=812 cacheRead=18902 cacheWrite=0",
    counts: { claude: 174, o200k: 166, cl100k: 167 },
  },
  {
    id: "identifiers-camel",
    role: "fit",
    kind: "code",
    text: "computeWorstCaseTokens rankSourcesByValueDensity registerPrefixInvalidationHandler readBudgetConfigFromProfile estimateContextTokensPreflight reconcileProviderReportedUsage accumulateEstimatorDriftSample formatInvalidationReceipt",
    counts: { claude: 41, o200k: 37, cl100k: 40 },
  },
  {
    id: "identifiers-snake",
    role: "fit",
    kind: "code",
    text: "compute_worst_case_tokens rank_sources_by_value_density register_prefix_invalidation_handler read_budget_config_from_profile estimate_context_tokens_preflight reconcile_provider_reported_usage",
    counts: { claude: 48, o200k: 30, cl100k: 30 },
  },
  {
    id: "numbers-dense",
    role: "fit",
    kind: "numbers",
    text: "18902 21171 0.12 1284 38.42 1000000 2026-07-28 14:02:11.482 3.75 0.0709 65536 200000 4096 1.0e-6 12,345,678 99.9% 0x1F4A9 255 127.0.0.1:8080",
    counts: { claude: 69, o200k: 92, cl100k: 92 },
  },
  {
    id: "hex-blob",
    role: "fit",
    kind: "opaque",
    text: "a3f9c2e881b47d05e6f1a90c3b7d24518fe0c69a7b3d1428f05c9e6a1d2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
    counts: { claude: 102, o200k: 103, cl100k: 103 },
  },
  {
    id: "base64-blob",
    role: "fit",
    kind: "opaque",
    text: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    counts: { claude: 54, o200k: 52, cl100k: 53 },
  },
  {
    id: "cjk-prose",
    role: "fit",
    kind: "cjk",
    text: "提示缓存依赖于前缀的精确匹配。因此，驱逐或重新排序已注入的内容会使后续的每一轮请求都无法命中缓存。应当在注入时进行预算控制，而不是事后驱逐。",
    counts: { claude: 69, o200k: 56, cl100k: 78 },
  },
  {
    id: "japanese-prose",
    role: "fit",
    kind: "cjk",
    text: "プロンプトキャッシュは接頭辞の完全一致に依存します。注入済みの内容を削除したり並べ替えたりすると、以降のすべてのターンがキャッシュミスになります。',",
    counts: { claude: 80, o200k: 52, cl100k: 80 },
  },
  {
    id: "accented-latin",
    role: "fit",
    kind: "unicode",
    text: "Le budget doit être appliqué au moment de l'injection, jamais par éviction ultérieure. Der Präfix ist nicht wirklich versiegelt — Modellwechsel, Profiländerung und Neuladen verändern ihn alle.",
    counts: { claude: 56, o200k: 43, cl100k: 51 },
  },
  {
    id: "indentation-heavy",
    role: "fit",
    kind: "code",
    text: "function outer() {\n    if (a) {\n        for (const x of xs) {\n            if (x.ok) {\n                try {\n                    doThing(x);\n                } catch (error) {\n                    report(error);\n                }\n            }\n        }\n    }\n}",
    counts: { claude: 58, o200k: 54, cl100k: 54 },
  },
  {
    id: "punctuation-heavy",
    role: "fit",
    kind: "code",
    text: "(((a+b)*(c-d))/((e%f)**g)) => [{...x, y: [1,2,3]}, ...ys].map(({a,b}) => a??b).filter(Boolean) ?? []; /* !@#$%^&*()_+-=[]{}|;':\",./<>? */",
    counts: { claude: 70, o200k: 66, cl100k: 65 },
  },
  {
    id: "xml-ish",
    role: "fit",
    kind: "markup",
    text: '<system-reminder>The user has a scratchpad directory. <tool name="read_file"><param name="file_path" type="string" required="true"/></tool></system-reminder><function_results><result index="0">ok</result></function_results>',
    counts: { claude: 60, o200k: 54, cl100k: 54 },
  },
  {
    id: "url-heavy",
    role: "fit",
    kind: "paths",
    text: "https://json-schema.org/draft/2020-12/schema https://api.anthropic.com/v1/messages/count_tokens https://github.com/example/repo/blob/main/packages/coding-agent/src/core/compaction/compaction.ts#L202-L230",
    counts: { claude: 69, o200k: 52, cl100k: 52 },
  },
  {
    id: "mixed-turn",
    role: "fit",
    kind: "mixed",
    text: "user: why is the cache missing every turn?\n\nassistant: The `/reload` you ran at 14:02 re-registered every tool, which changes the `tools` segment of the request. Anthropic keys the cache on an exact prefix match, so the whole 18,902-token prefix became a cache write instead of a cache read — about $0.0709 at the opus write rate.\n\n  packages/coding-agent/src/core/compaction/compaction.ts:202\n\nRun `/tokens audit` to see the per-server standing cost.",
    counts: { claude: 122, o200k: 112, cl100k: 113 },
  },
  {
    id: "h-prose-law",
    role: "holdout",
    kind: "prose",
    text: "Comments explain only a non-obvious algorithm, a workaround, a protocol or security constraint, or a genuine gotcha, and are shorter than the code they document. Never comment out code, narrate an edit, or restate the next line. State each fact once. Values get comments only when the choice is not obvious from the value itself.",
    counts: { claude: 71, o200k: 70, cl100k: 70 },
  },
  {
    id: "h-prose-release",
    role: "holdout",
    kind: "prose",
    text: "A release that changes no specification revision is a patch. A compatible revision change is a minor. A breaking change is a major. The gate checks both directions against the previous release tag, plus manifest-to-version agreement and hash freshness, with an auditable editorial re-lock reserved for typo-only edits.",
    counts: { claude: 65, o200k: 59, cl100k: 59 },
  },
  {
    id: "h-markdown-changelog",
    role: "holdout",
    kind: "markdown",
    text: "## 0.4.2 — unreleased\n\n### Fixed\n- `/reload` no longer silently voids the prompt cache; it now reports the\n  rewritten segment and its measured cost.\n- Budget admission is computed from the **worst case** estimate, so a source\n  that lands over its estimate cannot push the prefix past the cap.\n\n### Changed\n- `prefixBudget` moved from a build constant to a profile field.\n",
    counts: { claude: 93, o200k: 90, cl100k: 90 },
  },
  {
    id: "h-ts-class",
    role: "holdout",
    kind: "code",
    text: "export class DriftMonitor {\n  private readonly samples: DriftSample[] = [];\n\n  record(sample: DriftSample): void {\n    this.samples.push(sample);\n    if (this.samples.length > MAX_SAMPLES) this.samples.shift();\n  }\n\n  ratio(): number | undefined {\n    if (this.samples.length === 0) return undefined;\n    let estimated = 0;\n    let reported = 0;\n    for (const sample of this.samples) {\n      estimated += sample.estimated;\n      reported += sample.reported;\n    }\n    return estimated === 0 ? undefined : reported / estimated;\n  }\n}",
    counts: { claude: 135, o200k: 123, cl100k: 125 },
  },
  {
    id: "h-ts-guards",
    role: "holdout",
    kind: "code",
    text: 'function asRecord(value: unknown): Record<string, unknown> | undefined {\n  return typeof value === "object" && value !== null && !Array.isArray(value)\n    ? (value as Record<string, unknown>)\n    : undefined;\n}\n\nfunction readNumber(record: Record<string, unknown>, key: string): number | undefined {\n  const raw = record[key];\n  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;\n}',
    counts: { claude: 108, o200k: 94, cl100k: 93 },
  },
  {
    id: "h-json-config",
    role: "holdout",
    kind: "json",
    text: '{"budget":{"prefixTokens":24000,"conversationTokens":120000,"reserveOutputTokens":8000},"sources":[{"id":"system-prompt","required":true,"value":100},{"id":"tool-schemas","required":true,"value":95},{"id":"repo-survey","required":false,"value":60},{"id":"memory","required":false,"value":40}],"model":"claude-opus-5","calibration":{"family":"claude","ratio":1.03,"samples":42}}',
    counts: { claude: 104, o200k: 107, cl100k: 106 },
  },
  {
    id: "h-json-nested",
    role: "holdout",
    kind: "json",
    text: '{\n  "type": "object",\n  "properties": {\n    "op": { "type": "string", "enum": ["composition", "spend", "audit", "savings"] },\n    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 25 },\n    "expanded": { "type": "boolean", "default": false }\n  },\n  "required": ["op"],\n  "additionalProperties": false\n}',
    counts: { claude: 99, o200k: 104, cl100k: 104 },
  },
  {
    id: "h-shell-git",
    role: "holdout",
    kind: "shell",
    text: "$ git log --oneline -5\ne4945ec docs: agents\nf1307e1 fix(checkpoint): review getting frozen from a message not starting the chat\n53e80fe fix(checkpoint): multi-stage review for base branch, source branch, then ticket\na3b3368 feat(statusline): pick a palette theme when 24-bit color is a lie\nae0f13f fix(statusline): stop the start page crashing narrow terminals",
    counts: { claude: 98, o200k: 96, cl100k: 96 },
  },
  {
    id: "h-diff-config",
    role: "holdout",
    kind: "diff",
    text: '@@ -1,6 +1,9 @@\n {\n   "budget": {\n-    "prefixTokens": 16000\n+    "prefixTokens": 24000,\n+    "conversationTokens": 120000,\n+    "reserveOutputTokens": 8000\n   }\n }',
    counts: { claude: 59, o200k: 61, cl100k: 60 },
  },
  {
    id: "h-paths-win",
    role: "holdout",
    kind: "paths",
    text: "C:\\Users\\dev\\AppData\\Local\\Programs\\example\\resources\\app.asar node_modules/.bin/vitest ../../core/index.ts ./extensions/sypi-budget/invalidation.ts /var/folders/2k/8x9j1q_d5wz0m1r/T/sypi-test-9f3a2b/state.json",
    counts: { claude: 89, o200k: 74, cl100k: 73 },
  },
  {
    id: "h-logs-json",
    role: "holdout",
    kind: "logs",
    text: '{"ts":"2026-07-29T09:14:02.771Z","lvl":"warn","evt":"prefix.invalidate","cause":"mcp-server-added","server":"atlassian","addedTools":14,"prefixTokens":21884,"rewriteTokens":21884,"usd":0.08206}\n{"ts":"2026-07-29T09:14:31.004Z","lvl":"info","evt":"budget.admit","source":"repo-survey","estimate":3120,"worstCase":3744,"remaining":1122}',
    counts: { claude: 121, o200k: 117, cl100k: 117 },
  },
  {
    id: "h-uuid-ids",
    role: "holdout",
    kind: "opaque",
    text: "6d5c1f0a-2b7e-4c11-9f3a-0e8a7b21c4d9 c1b2a3d4-e5f6-4718-9a0b-1c2d3e4f5061 toolu_01A9FbT3kQ2xVn7pR4sYwZ6h msg_014ZxQpLmN8rT2vB5cD3eF7g example-not-a-real-key-XkQp2mNvT8rB5dC3eF7gH1jK4lM6nP9qR2sT5uV8wX1yZ",
    counts: { claude: 166, o200k: 162, cl100k: 164 },
  },
  {
    id: "h-hex-sha",
    role: "holdout",
    kind: "opaque",
    text: "e4945ecb1f2a3d4c5b6a7988990a1b2c3d4e5f60 f1307e1a2b3c4d5e6f708192a3b4c5d6e7f80912 53e80fe19283746556473829100918273645ac bd41f8c2 9f3a2b7c",
    counts: { claude: 92, o200k: 94, cl100k: 94 },
  },
  {
    id: "h-cjk-mixed",
    role: "holdout",
    kind: "cjk",
    text: "前缀并非真正密封：MCP 服务器的实时添加、动态工具注册、/reload、配置文件切换以及模型切换都会改变它。每一个事件都需要一个明确记录的失效条目和成本。",
    counts: { claude: 62, o200k: 52, cl100k: 66 },
  },
  {
    id: "h-korean",
    role: "holdout",
    kind: "cjk",
    text: "프롬프트 캐시는 접두사의 정확한 일치에 의존합니다. 주입된 내용을 제거하거나 순서를 바꾸면 이후의 모든 턴이 캐시 미스가 됩니다.",
    counts: { claude: 83, o200k: 42, cl100k: 73 },
  },
  {
    id: "h-emoji",
    role: "holdout",
    kind: "unicode",
    text: "status: ✓ ok · ⚠ warn · ✗ fail — arrows ↑↓←→ box \u2500\u2502\u250c\u2510\u2514\u2518 and a few emoji 🚀🔥📊🧪 mixed into plain text",
    counts: { claude: 57, o200k: 46, cl100k: 51 },
  },
  {
    id: "h-yaml",
    role: "holdout",
    kind: "markup",
    text: "id: ISSUE-4419\ntitle: document every prefix-invalidation event\nstatus: todo\npriority: high\ntags:\n  - e8\n  - budget\ndepends_on:\n  - ISSUE-4180\ncreated_at: 2026-07-28",
    counts: { claude: 58, o200k: 55, cl100k: 55 },
  },
  {
    id: "h-sql",
    role: "holdout",
    kind: "code",
    text: "SELECT s.server_name, COUNT(*) AS tool_count, SUM(t.schema_tokens) AS standing_tokens FROM mcp_tools t JOIN mcp_servers s ON s.id = t.server_id WHERE s.active = 1 GROUP BY s.server_name HAVING SUM(t.schema_tokens) > 1000 ORDER BY standing_tokens DESC LIMIT 20;",
    counts: { claude: 83, o200k: 67, cl100k: 67 },
  },
  {
    id: "h-html",
    role: "holdout",
    kind: "markup",
    text: '<div class="prefix-map" data-total="21884"><span class="seg seg--system" style="width:6.2%" title="system prompt · 1,357 tokens"></span><span class="seg seg--tools" style="width:86.4%" title="tool schemas · 18,902 tokens"></span></div>',
    counts: { claude: 73, o200k: 72, cl100k: 72 },
  },
  {
    id: "h-longwords",
    role: "holdout",
    kind: "prose",
    text: "internationalization localization deserialization instrumentation interoperability characteristically incomprehensibility counterproductive overgeneralization antidisestablishmentarianism",
    counts: { claude: 27, o200k: 24, cl100k: 25 },
  },
  {
    id: "h-numbers-table",
    role: "holdout",
    kind: "numbers",
    text: "source            tokens   worst   value\nsystem-prompt      1,357   1,628     100\ntool-schemas      18,902  22,682      95\nrepo-survey        3,120   3,744      60\nmemory-digest        842   1,010      40\nTOTAL             24,221  29,064",
    counts: { claude: 72, o200k: 85, cl100k: 85 },
  },
  {
    id: "h-mixed-turn2",
    role: "holdout",
    kind: "mixed",
    text: "user: /tokens audit\n\nassistant: Three servers put 18,902 tokens of schema on every request:\n\n  atlassian   14 tools   9,204\n  mysql        6 tools   5,118\n  swagger      9 tools   4,580\n\nRemoving `atlassian` will not shrink the prefix until the next `/reload` — the host exposes no unregister seam, so the schemas stay live for the rest of this session.",
    counts: { claude: 91, o200k: 97, cl100k: 95 },
  },
];
