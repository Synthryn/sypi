import { describe, expect, it } from "vitest";
import type { ModelsSource, ProviderEntry, SignInAccount } from "../../runtime/models.ts";
import { createLogin, routeSettingsOf } from "./login.ts";

const entry = (requires: string[]): ProviderEntry => ({
  id: "scoped",
  label: "Scoped",
  flow: "api-key",
  requires,
  secretOptional: false,
  accounts: [],
});

describe("account settings in the sign-in form", () => {
  it("asks one field per route setting, and a JSON document for anything else", () => {
    expect(routeSettingsOf(entry(["route.account"]))).toEqual(["account"]);
    expect(routeSettingsOf(entry(["route.host", "route.region"]))).toEqual(["host", "region"]);
    expect(routeSettingsOf(entry(["team", "project"]))).toBeNull();
    expect(routeSettingsOf(entry([]))).toBeNull();
    expect(routeSettingsOf(undefined)).toBeNull();
  });

  it("sends the named settings under route, trimmed, with the key", async () => {
    const saved: { account: SignInAccount; key: string }[] = [];
    const provider = entry(["route.account"]);
    const source = {
      providers: async () => ({ ok: true, providers: [provider] }),
      apiKey: async (_: ProviderEntry, account: SignInAccount, key: string) => {
        saved.push({ account, key });
        return { ok: true };
      },
    } as unknown as ModelsSource;
    const login = createLogin({
      source,
      config: () =>
        ({
          defaultAccount: "default",
          signInModels: {},
          keyMask: "*",
          keySavedDone: "saved {provider}",
          signedInDone: "in {provider}",
        }) as never,
    });
    await login.open({ provider: "scoped" });
    login.setField("model", "some-model");
    login.setSetting("account", "  0123456789abcdef0123456789abcdef \n");
    login.editSecret("sk-1");
    await login.submit();
    expect(saved).toEqual([
      {
        account: {
          accountId: "default",
          model: "some-model",
          optionsJson: '{"route":{"account":"0123456789abcdef0123456789abcdef"}}',
        },
        key: "sk-1",
      },
    ]);
  });

  it("keeps the characters a same-length edit leaves under the mask", async () => {
    const saved: string[] = [];
    const provider = entry([]);
    const source = {
      providers: async () => ({ ok: true, providers: [provider] }),
      apiKey: async (_: ProviderEntry, __: SignInAccount, key: string) => {
        saved.push(key);
        return { ok: true };
      },
    } as unknown as ModelsSource;
    const login = createLogin({
      source,
      config: () =>
        ({
          defaultAccount: "default",
          signInModels: {},
          keyMask: "*",
          keySavedDone: "saved {provider}",
          signedInDone: "in {provider}",
        }) as never,
    });
    await login.open({ provider: "scoped" });
    login.setField("model", "some-model");
    login.editSecret("abc");
    // Typing over the middle mask keeps the length, so nothing redraws between the two edits.
    login.editSecret("*y*");
    login.editSecret("**z");
    await login.submit();
    expect(saved).toEqual(["ayz"]);
  });
});
