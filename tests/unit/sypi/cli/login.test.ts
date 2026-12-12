import { describe, expect, it, vi } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/login.ts";
import { run as runLogout } from "../../../../apps/sypi/src/cli/logout.ts";
import type { ProviderEntry, ModelsSource } from "../../../../apps/sypi/src/runtime/models.ts";
import { harness } from "./support.ts";

const provider = (extra: Partial<ProviderEntry>): ProviderEntry => ({
  id: "p",
  flow: "api-key",
  label: "Provider",
  requires: [],
  secretOptional: false,
  accounts: [],
  ...extra,
});

function source(providers: ProviderEntry[]) {
  const calls = {
    apiKey: vi.fn<() => Promise<{ ok: true }>>(() => Promise.resolve({ ok: true as const })),
    begin: vi.fn<
      () => Promise<{ ok: true; challenge: { loginId: string; url: string; userCode: string } }>
    >(() =>
      Promise.resolve({
        ok: true as const,
        challenge: { loginId: "L1", url: "https://sign.in/x", userCode: "ABCD-1234" },
      }),
    ),
    finish: vi.fn<(id: string, code: string) => Promise<{ ok: true }>>((_id, _code) =>
      Promise.resolve({ ok: true as const }),
    ),
    cancel: vi.fn<(id?: string) => Promise<{ ok: true }>>(() =>
      Promise.resolve({ ok: true as const }),
    ),
    signOut: vi.fn<(id: string) => Promise<{ ok: true }>>((_id) =>
      Promise.resolve({ ok: true as const }),
    ),
  };
  const models = {
    providers: () => Promise.resolve({ ok: true, storageWarning: undefined, providers }),
    ...calls,
  } as unknown as ModelsSource;
  return { models, calls };
}

describe("sypi --login", () => {
  it("stores a pasted key through the runtime", async () => {
    const { models, calls } = source([provider({ id: "acme", models: [{ id: "m1", name: "M" }] })]);
    const io = harness({ source: models, answers: ["sk-pasted"] });
    expect(await run(["acme"], io)).toBe(0);
    expect(calls.apiKey).toHaveBeenCalledWith(
      expect.objectContaining({ id: "acme" }),
      expect.objectContaining({ accountId: "default", model: "m1" }),
      "sk-pasted",
    );
    expect(io.text()).toContain("Signed in to Provider");
    expect(io.text()).not.toContain("sk-pasted");
  });

  it("refuses an empty key but accepts one for a provider where the key is optional", async () => {
    const strict = source([provider({ models: [{ id: "m", name: "M" }] })]);
    const refused = harness({ source: strict.models, answers: [""] });
    expect(await run(["p"], refused)).toBe(1);
    expect(strict.calls.apiKey).not.toHaveBeenCalled();

    const optional = source([provider({ secretOptional: true, models: [{ id: "m", name: "M" }] })]);
    expect(await run(["p"], harness({ source: optional.models, answers: [""] }))).toBe(0);
    expect(optional.calls.apiKey).toHaveBeenCalled();
  });

  it("prints why the provider refused a key, and fails", async () => {
    const { models, calls } = source([
      provider({ label: "OpenRouter", models: [{ id: "m", name: "M" }] }),
    ]);
    calls.apiKey.mockResolvedValueOnce({
      ok: false,
      reason: "OpenRouter rejected the key (HTTP 401)",
    } as never);
    const io = harness({ source: models, answers: ["sk-wrong"] });
    expect(await run(["p", "--account", "work"], io)).toBe(1);
    expect(calls.apiKey).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ accountId: "work" }),
      "sk-wrong",
    );
    expect(io.stderr.join("")).toContain("sypi: OpenRouter rejected the key (HTTP 401)");
    expect(io.text()).not.toContain("Signed in");
  });

  it("finishes a browser sign-in with the pasted code", async () => {
    const { models, calls } = source([
      provider({ flow: "oauth", models: [{ id: "m", name: "M" }] }),
    ]);
    const io = harness({ source: models, answers: ["the-code"] });
    expect(await run(["p"], io)).toBe(0);
    expect(io.text()).toContain("https://sign.in/x");
    expect(calls.finish).toHaveBeenCalledWith("L1", "the-code");
  });

  it("starts a subscription on its provider's default without asking for a model", async () => {
    // A fresh home: no saved sign-in model for anthropic, so nothing names one before sign-in.
    const { models, calls } = source([
      provider({ id: "anthropic", flow: "oauth", modelAfterSignIn: true }),
    ]);
    const io = harness({ source: models, answers: ["the-code"] });
    expect(await run(["anthropic"], io)).toBe(0);
    expect(io.asked.some((question) => question.startsWith("Model"))).toBe(false);
    expect(calls.begin).toHaveBeenCalledWith(
      expect.objectContaining({ id: "anthropic" }),
      expect.objectContaining({ model: "" }),
    );
    expect(calls.finish).toHaveBeenCalledWith("L1", "the-code");
  });

  it("cancels a browser sign-in when no code is entered", async () => {
    const { models, calls } = source([
      provider({ flow: "oauth", models: [{ id: "m", name: "M" }] }),
    ]);
    expect(await run(["p"], harness({ source: models, answers: [""] }))).toBe(1);
    expect(calls.cancel).toHaveBeenCalledWith("L1");
    expect(calls.finish).not.toHaveBeenCalled();
  });

  it("shows the device code and waits for approval", async () => {
    const { models, calls } = source([
      provider({ flow: "device-code", models: [{ id: "m", name: "M" }] }),
    ]);
    const io = harness({ source: models });
    expect(await run(["p"], io)).toBe(0);
    expect(io.text()).toContain("ABCD-1234");
    expect(calls.finish).toHaveBeenCalledWith("L1", "");
  });

  it("reports an unknown provider and one the runtime cannot add", async () => {
    const { models } = source([provider({ id: "p", refusal: "not yet" })]);
    const unknown = harness({ source: models });
    expect(await run(["nope"], unknown)).toBe(1);
    expect(unknown.stderr.join("")).toContain("no provider");
    const refused = harness({ source: models });
    expect(await run(["p"], refused)).toBe(1);
    expect(refused.stderr.join("")).toContain("not yet");
  });
});

describe("sypi --logout", () => {
  const account = {
    credentialId: "cred-1",
    accountId: "work",
    model: "m",
    billing: "API billing" as const,
  };
  it("signs out of the named provider and leaves the others", async () => {
    const { models, calls } = source([
      provider({ id: "a", accounts: [account] }),
      provider({ id: "b", accounts: [{ ...account, credentialId: "cred-2" }] }),
    ]);
    const io = harness({ source: models });
    expect(await runLogout(["a"], io)).toBe(0);
    expect(calls.signOut).toHaveBeenCalledTimes(1);
    expect(calls.signOut).toHaveBeenCalledWith("cred-1");
  });

  it("asks which account when several exist, and fails when none is signed in", async () => {
    const { models, calls } = source([
      provider({ id: "a", accounts: [account] }),
      provider({ id: "b", accounts: [{ ...account, credentialId: "cred-2" }] }),
    ]);
    expect(await runLogout([], harness({ source: models, answers: ["2"] }))).toBe(0);
    expect(calls.signOut).toHaveBeenCalledWith("cred-2");
    const none = source([provider({ id: "a" })]);
    expect(await runLogout(["a"], harness({ source: none.models }))).toBe(1);
  });

  it("signs out of one account of a provider with several, named or chosen", async () => {
    const two = [account, { ...account, credentialId: "cred-2", accountId: "home" }];
    const named = source([provider({ id: "a", accounts: two })]);
    expect(await runLogout(["a", "home"], harness({ source: named.models }))).toBe(0);
    expect(named.calls.signOut.mock.calls).toEqual([["cred-2"]]);
    const chosen = source([provider({ id: "a", accounts: two })]);
    expect(await runLogout(["a"], harness({ source: chosen.models, answers: ["1"] }))).toBe(0);
    expect(chosen.calls.signOut.mock.calls).toEqual([["cred-1"]]);
    const missing = source([provider({ id: "a", accounts: two })]);
    expect(await runLogout(["a", "nobody"], harness({ source: missing.models }))).toBe(1);
    expect(missing.calls.signOut).not.toHaveBeenCalled();
  });
});
