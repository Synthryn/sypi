import { describe, expect, it } from "vitest";
import { catalogLimit } from "../../../../packages/runtime/src/service/catalog-limit.ts";
import type { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const accounts = (provider: string, sources: string[], known: string[]) =>
  ({
    auth: { store: { get: () => ({ binding: { provider } }) } },
    modelSources: sources,
    offline: true,
    catalogs: { resolve: () => Promise.resolve(known.map((id) => ({ id }))) },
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
});
