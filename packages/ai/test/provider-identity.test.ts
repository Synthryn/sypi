import { describe, expect, it } from "vitest";
import { MODELS } from "../src/models.generated.ts";
import {
  FIRST_PARTY_IDENTITY_PROVIDER,
  validateProviderIdentity,
} from "../src/provider-identity.ts";

describe("provider presentation identity", () => {
  it("allows first-party presentation only for Anthropic", () => {
    expect(FIRST_PARTY_IDENTITY_PROVIDER).toBe("anthropic");
    expect(() =>
      validateProviderIdentity("github-copilot", {
        "User-Agent": "GitHubCopilotChat/0.35.0",
      }),
    ).toThrow("Provider github-copilot declares a non-SyPi User-Agent");
    expect(() =>
      validateProviderIdentity("kimi-coding", {
        "User-Agent": "sypi",
        "X-Msh-Platform": "kimi_code_cli",
      }),
    ).toThrow("Provider kimi-coding declares first-party presentation header X-Msh-Platform");
    expect(() =>
      validateProviderIdentity("anthropic", {
        "User-Agent": "claude-code/1.0",
        "x-app": "cli",
      }),
    ).not.toThrow();
  });

  it("keeps every generated non-Anthropic model identity honest", () => {
    for (const [provider, catalog] of Object.entries(MODELS)) {
      for (const model of Object.values(catalog)) {
        expect(() => validateProviderIdentity(provider, model.headers)).not.toThrow();
      }
    }
  });
});
