import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "../../vitest.base.ts";

/**
 * Suites that reach a real provider. They resolve credentials from the user's
 * `~/.pi/agent/auth.json` (refreshing and rewriting OAuth tokens in place) and
 * gate their cases on provider API keys in the environment, so with keys present
 * they issue live, billed requests. That fails L16 on three counts — real user
 * state, network, and wall clock — so they stay out of the default gate and run
 * only under `npm run test:packages:live` (vitest `--mode live`).
 */
const liveProviderTests = [
	"test/abort.test.ts",
	"test/anthropic-eager-tool-input-e2e.test.ts",
	"test/anthropic-long-cache-retention-e2e.test.ts",
	"test/anthropic-opus-4-8-smoke.test.ts",
	"test/anthropic-thinking-disable.test.ts",
	"test/anthropic-tool-name-normalization.test.ts",
	"test/azure-openai-base-url.test.ts",
	"test/bedrock-models.test.ts",
	"test/bedrock-thinking-payload.test.ts",
	"test/cache-retention.test.ts",
	"test/context-overflow.test.ts",
	"test/cross-provider-handoff.test.ts",
	"test/empty.test.ts",
	"test/env-api-keys.test.ts",
	"test/fireworks-models.test.ts",
	"test/google-thinking-disable.test.ts",
	"test/google-vertex-api-key-resolution.test.ts",
	"test/image-tool-result.test.ts",
	"test/images.test.ts",
	"test/interleaved-thinking.test.ts",
	"test/openai-codex-cache-affinity-e2e.test.ts",
	"test/openai-completions-empty-tools.test.ts",
	"test/openai-completions-thinking-as-text.test.ts",
	"test/openai-responses-cache-affinity-e2e.test.ts",
	"test/openai-responses-reasoning-replay-e2e.test.ts",
	"test/openai-responses-tool-result-images.test.ts",
	"test/openrouter-cache-write-repro.test.ts",
	"test/responseid.test.ts",
	"test/stream.test.ts",
	"test/together-models.test.ts",
	"test/tokens.test.ts",
	"test/tool-call-id-normalization.test.ts",
	"test/tool-call-without-result.test.ts",
	"test/total-tokens.test.ts",
	"test/unicode-surrogate.test.ts",
	"test/xhigh.test.ts",
	"test/zen.test.ts",
];

export default defineConfig(({ mode }) =>
	mergeConfig(
		baseConfig,
		// `--mode live` runs exactly the excluded set; the default run is its complement.
		mode === "live"
			? { test: { include: liveProviderTests } }
			: { test: { exclude: ["**/node_modules/**", ...liveProviderTests] } },
	),
);
