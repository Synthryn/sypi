import { InMemoryCredentialStore } from "@synthryn/sypi-ai";
import { ModelRuntime } from "@synthryn/sypi-coding-agent";
import { describe, expect, it } from "vitest";

describe("Anthropic protected-store credentials", () => {
  it.each([
    ["API key", "sk-ant-api03-test"],
    ["enterprise credential", "sk-ant-api03-enterprise"],
  ])("resolves injected %s without network or external binaries", async (_kind, key) => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => ({ type: "api_key", key }));
    const runtime = await ModelRuntime.create({ credentials, modelsPath: null });

    expect((await runtime.getAuth("anthropic"))?.auth.apiKey).toBe(key);
  });
});
