import { describe, expect, it } from "vitest";
import { catalogLimit } from "../../../../packages/runtime/src/service/catalog-limit.ts";
import type { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const accounts = (
  provider: string,
  sources: string[],
  known: (string | { id: string; deprecated: true })[],
  live = true,
) =>
  ({
    listedByProvider: () => live,
    auth: { store: { get: () => ({ binding: { provider } }) } },
    modelSources: sources,
    offline: true,
    catalogs: {
      resolve: () => Promise.resolve(known.map((id) => (typeof id === "string" ? { id } : id))),
    },
  }) as unknown as ProviderAccounts;

describe("catalogLimit", () => {
  it("names the catalog models an account's own listing leaves out", async () => {
    const limit = await catalogLimit(accounts("anthropic", ["models.dev"], ["a", "b", "c"]), "id", [
      { id: "a" },
    ]);
    expect(limit?.models).toEqual(["b", "c"]);
  });

  it("says nothing when the account lists everything the catalog knows", async () => {
    expect(
      await catalogLimit(accounts("anthropic", ["models.dev"], ["a", "b"]), "id", [
        { id: "a" },
        { id: "b" },
      ]),
    ).toBeUndefined();
  });

  it("says nothing with the public catalogs off", async () => {
    expect(
      await catalogLimit(accounts("anthropic", ["provider"], ["a", "b"]), "id", [{ id: "a" }]),
    ).toBeUndefined();
  });

  it("does not count a dated or dotted id as a different model", async () => {
    expect(
      await catalogLimit(
        accounts("anthropic", ["models.dev"], ["claude-opus-4-1", "claude-4.6"]),
        "id",
        [{ id: "claude-opus-4-1-20250805" }, { id: "claude-4-6" }],
      ),
    ).toBeUndefined();
  });

  it("does not count a retired catalog model as left out", async () => {
    expect(
      await catalogLimit(
        accounts("anthropic", ["models.dev"], ["a", { id: "old", deprecated: true }]),
        "id",
        [{ id: "a" }],
      ),
    ).toBeUndefined();
  });

  it("does not call a fallback listing limited", async () => {
    expect(
      await catalogLimit(accounts("anthropic", ["models.dev"], ["a", "b", "c"], false), "id", [
        { id: "a" },
      ]),
    ).toBeUndefined();
  });

  it("leaves a ChatGPT plan out of the whole OpenAI API catalog", async () => {
    expect(
      await catalogLimit(accounts("openai-codex", ["models.dev"], ["a", "b", "c"]), "id", [
        { id: "a" },
      ]),
    ).toBeUndefined();
  });
});
