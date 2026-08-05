import { describe, expect, it } from "vitest";
import {
  countTokens,
  measureText,
  resolveTokenizer,
  TOKEN_ERROR_BOUND,
  tokenErrorBound,
  UNKNOWN_MODEL_BOUND,
  worstCaseTokens,
} from "../src/tokens.ts";

const UNCALIBRATED_MODEL = "some-vendor-model-v1";
const TEXT = "export function admit(source: Source): boolean {\n  return source.tokens > 0;\n}\n";

describe("worst-case token bounds", () => {
  it("spends the unknown-model bound for an uncalibrated family at every entry point", () => {
    const choice = resolveTokenizer(UNCALIBRATED_MODEL);
    expect(choice.calibrated).toBe(false);
    expect(tokenErrorBound(choice)).toBe(UNKNOWN_MODEL_BOUND);

    const count = countTokens(TEXT, { model: UNCALIBRATED_MODEL });
    expect(count.bound).toBe(UNKNOWN_MODEL_BOUND);
    expect(worstCaseTokens(count.tokens, choice)).toBe(count.worstCase);
    expect(measureText(TEXT, choice).worstCase).toBe(count.worstCase);
  });

  it("spends the measured bound when the model was matched to a family", () => {
    const choice = resolveTokenizer("claude-opus-5");
    expect(choice.calibrated).toBe(true);
    expect(tokenErrorBound(choice)).toBe(TOKEN_ERROR_BOUND.claude);

    const count = countTokens(TEXT, { model: "claude-opus-5" });
    expect(count.bound).toBe(TOKEN_ERROR_BOUND.claude);
    expect(worstCaseTokens(count.tokens, choice)).toBe(count.worstCase);
  });

  it("treats a bare family as calibrated", () => {
    expect(tokenErrorBound("o200k")).toBe(TOKEN_ERROR_BOUND.o200k);
    expect(worstCaseTokens(1000, "o200k")).toBe(Math.ceil(1000 * (1 + TOKEN_ERROR_BOUND.o200k)));
  });
});

describe("provider-reported counts", () => {
  it("honours a reported zero for empty text", () => {
    const count = countTokens("", { model: "claude-opus-5", reported: 0 });
    expect(count.source).toBe("provider");
    expect(count.tokens).toBe(0);
    expect(count.bound).toBe(0);
  });

  it("rejects a reported zero for text that has characters", () => {
    const count = countTokens(TEXT, { model: "claude-opus-5", reported: 0 });
    expect(count.source).toBe("tokenizer");
    expect(count.tokens).toBeGreaterThan(0);
    expect(count.bound).toBe(TOKEN_ERROR_BOUND.claude);
  });

  it("rejects a non-finite or negative reported count", () => {
    for (const reported of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      const count = countTokens(TEXT, { model: "claude-opus-5", reported });
      expect(count.source).toBe("tokenizer");
      expect(count.tokens).toBeGreaterThan(0);
    }
  });

  it("honours a positive reported count exactly", () => {
    const count = countTokens(TEXT, { model: "claude-opus-5", reported: 41.2 });
    expect(count.source).toBe("provider");
    expect(count.tokens).toBe(42);
    expect(count.worstCase).toBe(42);
  });
});
