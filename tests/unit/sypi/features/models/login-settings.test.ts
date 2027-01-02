import { describe, expect, it } from "vitest";
import type {
  ModelsSource,
  ProviderEntry,
  SignInAccount,
} from "../../../../../apps/sypi/src/runtime/models.ts";
import { createLogin } from "../../../../../apps/sypi/src/features/models/login.ts";
import { routeSettingsOf } from "../../../../../apps/sypi/src/features/models/login-route.ts";
import { signInId } from "../../../../../apps/sypi/src/features/models/model.ts";

const entry = (requires: string[]): ProviderEntry => ({
  id: "scoped",
  label: "Scoped",
  flow: "api-key",
  requires,
  secretOptional: false,
  accounts: [],
});

const WORDS = {
  defaultAccount: "default",
  signInModels: {},
  signInUrls: {},
  signInAccounts: {},
  keyMask: "*",
  keySavedDone: "saved {provider}",
  signedInDone: "in {provider}",
};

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
      config: () => WORDS as never,
    });
    await login.open({ provider: "scoped" });
    login.setField("model", "some-model");
    login.setSetting("account", "  0123456789abcdef0123456789abcdef \n");
    login.editSecret("sk-1");
    await login.submit();
    expect(saved).toEqual([
      {
        account: {
          accountId: "scoped",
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
      config: () => WORDS as never,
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

const endpoint = (accounts: ProviderEntry["accounts"] = []): ProviderEntry => ({
  ...entry(["route.url", "route.confirm"]),
  secretOptional: true,
  accounts,
});
const REMOTE = "https://llm.example.com";

/** A login over a source that records each account it is asked to store. */
function endpointLogin(provider: ProviderEntry, config: Record<string, unknown> = {}) {
  const saved: SignInAccount[] = [];
  const source = {
    providers: async () => ({ ok: true, providers: [provider] }),
    apiKey: async (_: ProviderEntry, account: SignInAccount) => {
      saved.push(account);
      return { ok: true };
    },
  } as unknown as ModelsSource;
  let current = { ...WORDS, ...config };
  const login = createLogin({ source, config: () => current as never });
  return {
    login,
    saved,
    reconfigure: (next: Record<string, unknown>) => {
      current = { ...current, ...next };
    },
  };
}

describe("opening straight at a sign-in", () => {
  const entries: ProviderEntry[] = [
    { ...endpoint(), method: "builder", label: "By builder" },
    { ...endpoint(), method: "idc", label: "By IdC" },
  ];
  const opened = async (wanted: string) => {
    const source = { providers: async () => ({ ok: true, providers: entries }) };
    const login = createLogin({
      source: source as unknown as ModelsSource,
      config: () => WORDS as never,
    });
    await login.open({ provider: wanted });
    return login.state.get();
  };

  it.each(entries)("shows the form of the entry the picker named ($method)", async (wanted) => {
    expect(await opened(signInId(wanted))).toMatchObject({ stage: "form", provider: wanted });
  });

  it.each(["scoped", `scoped:${endpoint().flow}`])(
    "still takes %s, for the first entry of that name",
    async (wanted) => {
      expect(await opened(wanted)).toMatchObject({ stage: "form", provider: entries[0] });
    },
  );
});

describe("confirming a remote host", () => {
  it("asks before storing a remote https address; Allow records its origin, Cancel stores nothing", async () => {
    const { login, saved } = endpointLogin(endpoint());
    await login.open({ provider: "scoped" });
    login.setField("model", "m");
    login.setSetting("url", `${REMOTE}/v1/chat/completions`);
    await login.submit();
    expect(login.state.get().confirm).toBe(REMOTE);
    expect(saved).toEqual([]);
    login.decline();
    expect(login.state.get().confirm).toBeUndefined();
    expect(saved).toEqual([]);
    await login.submit();
    await login.allow();
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0]?.optionsJson ?? "")).toEqual({
      route: { url: `${REMOTE}/v1/chat/completions`, confirm: REMOTE },
    });
  });

  it("asks for nothing on loopback http, or when the account already confirmed that origin", async () => {
    const loopback = endpointLogin(endpoint());
    await loopback.login.open({ provider: "scoped" });
    loopback.login.setField("model", "m");
    loopback.login.setSetting("url", "http://127.0.0.1:8080/v1/chat/completions");
    await loopback.login.submit();
    expect(loopback.login.state.get().confirm).toBeUndefined();
    expect(loopback.saved).toHaveLength(1);

    const known = endpointLogin(
      endpoint([
        {
          credentialId: "c",
          accountId: "default",
          model: "m",
          billing: "API billing",
          confirmed: REMOTE,
        },
      ]),
    );
    await known.login.open({ provider: "scoped" });
    known.login.setField("model", "m");
    known.login.setSetting("url", `${REMOTE}/v1/chat/completions`);
    await known.login.submit();
    expect(known.login.state.get().confirm).toBeUndefined();
    expect(JSON.parse(known.saved[0]?.optionsJson ?? "").route.confirm).toBe(REMOTE);
  });

  it("starts from the address and account named in the settings, and they never confirm", async () => {
    const { login, saved, reconfigure } = endpointLogin(endpoint(), {
      signInUrls: { scoped: `${REMOTE}/v1/chat/completions` },
      signInAccounts: { scoped: "work" },
      signInModels: { scoped: "big" },
    });
    await login.open({ provider: "scoped" });
    expect(login.state.get()).toMatchObject({
      accountId: "work",
      model: "big",
      settings: { url: `${REMOTE}/v1/chat/completions` },
    });
    await login.submit();
    expect(login.state.get().confirm).toBe(REMOTE);
    expect(saved).toEqual([]);
    // A reloaded file changes what the next sign-in starts with.
    reconfigure({ signInUrls: { scoped: "http://127.0.0.1:9/v1/chat/completions" } });
    await login.open({ provider: "scoped" });
    expect(login.state.get().settings["url"]).toBe("http://127.0.0.1:9/v1/chat/completions");
  });
});
