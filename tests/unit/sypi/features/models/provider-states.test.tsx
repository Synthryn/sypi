import { describe, expect, it, vi } from "vitest";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import type { ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import { account, entry, mountModels, provider } from "./harness.tsx";

const CLAUDE = [
  entry("anthropic", "Anthropic", "Claude Opus", { releaseDate: "2025-06-01" }),
  entry("anthropic", "Anthropic", "Claude Old", { releaseDate: "2023-01-01", deprecated: true }),
];
const LOCAL = entry("ollama", "Ollama", "Qwen Coder", { local: true });
const XAI = entry("xai", "xAI", "Grok Four");

/** Anthropic lists 2 of the 4 the catalog knows; Ollama is local; xAI times out until it is retried. */
function scenario() {
  const base = inMemoryModels({
    models: [],
    providers: [
      provider("anthropic", "Anthropic", "api-key", [account("anthropic", "claude-opus")]),
      provider("ollama", "Ollama", "keyless", [account("ollama", "qwen-coder")]),
      provider("xai", "xAI", "api-key", [account("xai", "grok-four")]),
    ],
  });
  let up = false;
  const asked: (string | undefined)[] = [];
  const failure = { provider: "xAI", reason: "Request timed out", credentialId: "credential-xai" };
  const models = vi.fn<NonNullable<ModelsSource["models"]>>((credentialId) => {
    asked.push(credentialId);
    if (credentialId === "credential-xai")
      return Promise.resolve({
        ok: true,
        models: up ? [XAI] : [],
        current: undefined,
        failures: up ? [] : [failure],
      });
    return Promise.resolve({
      ok: true,
      models: [...CLAUDE, LOCAL],
      current: undefined,
      failures: up ? [] : [failure],
      narrowed: [
        {
          provider: "Anthropic",
          providerId: "anthropic",
          credentialId: "credential-anthropic",
          listed: 2,
          notice: "Showing the 2 models your account lists",
          models: ["claude-a", "claude-b"],
        },
      ],
    });
  });
  const source: ModelsSource = { ...base, models };
  return { source, asked, recover: () => (up = true) };
}

const open = async () => {
  const s = scenario();
  const m = await mountModels(s.source, {}, { columns: 120, rows: 40 });
  await m.actions.run("model.pick");
  await m.settle();
  return { m, ...s };
};

describe("provider states in the model picker", () => {
  it("says an account lists fewer models than its catalog, with both counts", async () => {
    const { m } = await open();
    expect(m.frame()).toContain("Anthropic · limited by account (your plan lists 2 of 4)");
  });

  it("marks a provider that runs on this machine as local", async () => {
    const { m } = await open();
    expect(m.frame()).toContain("Ollama · local");
  });

  it("marks a deprecated model", async () => {
    const { m } = await open();
    expect(
      m
        .frame()
        .split("\n")
        .find((l) => l.includes("Claude Old")),
    ).toContain("deprecated");
  });

  it("shows why a provider could not list, with Retry", async () => {
    const { m } = await open();
    // The list scrolls, and five groups outrun it; narrowing to the provider brings its row into view.
    await m.keys("xai");
    const frame = m.frame();
    expect(frame).toContain("xAI · could not list");
    expect(frame).toContain("Request timed out");
    expect(frame).toContain("Retry");
  });

  it("asks again for only that provider's models when Retry is chosen", async () => {
    const { m, asked, recover } = await open();
    recover();
    await m.keys("xai{Enter}");
    expect(asked.at(-1)).toBe("credential-xai");
    expect(m.frame()).toContain("Grok Four");
    expect(m.frame()).not.toContain("could not list");
  });
});

describe("provider short names", () => {
  it("heads the limit notice with the same short name as its provider's models", async () => {
    const s = scenario();
    const m = await mountModels(
      s.source,
      { models: { providerNames: { anthropic: "Claude" } } },
      { columns: 120, rows: 40 },
    );
    await m.actions.run("model.pick");
    await m.settle();
    const frame = m.frame();
    expect(frame).toContain("Claude · limited by account (your plan lists 2 of 4)");
    expect(frame).not.toContain("Anthropic · limited");
  });
});
