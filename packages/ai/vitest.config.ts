import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "../../vitest.base.ts";

/**
 * Suites that reach a real provider. They gate their cases on provider API keys
 * in the environment and on stored credentials, so with either present they
 * issue live, billed requests — network and wall clock both, which keeps them
 * out of the default gate and under `npm run test:packages:live` (vitest
 * `--mode live`) alone.
 *
 * Stored credentials resolve out of a throwaway path unless the run sets
 * `SYPI_CODING_AGENT_DIR`; see `test/oauth.ts`. A live run left unconfigured
 * therefore reads and rewrites nobody's real credential file.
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
