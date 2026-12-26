import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setCustomProviders } from "../../../../packages/runtime/src/providers/custom-file/state.ts";
import {
  apiKeyProviders,
  providerCatalogue,
} from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { ANTHROPIC_PLAN_MODEL } from "../../../../packages/runtime/src/providers/anthropic/models.ts";
import { setup, signIn } from "./host-accounts-fixtures.ts";

let dir = "";
let file = "";
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "sypi-custom-file-"));
  file = join(dir, "providers.json");
});
afterEach(() => {
  setCustomProviders([], []);
  rmSync(dir, { recursive: true, force: true });
});

const write = (providers: unknown[]) => writeFileSync(file, JSON.stringify({ providers }));
const lab = {
  id: "my-lab",
  label: "My Lab",
  kind: "openai-compatible",
  url: "https://llm.example.com/v1/chat/completions",
  key: { env: "MY_LAB_KEY" },
  models: [
    {
      id: "big",
      name: "Big",
      contextWindow: 200_000,
      vision: true,
      pricing: { input: 1, output: 3 },
    },
    { id: "small" },
  ],
};
const box = (env: NodeJS.ProcessEnv = { MY_LAB_KEY: "lab-secret-value-1234" }) =>
  setup(() => new Response("{}"), env);

it("starts with a saved account it cannot build yet, and builds it once the file loads", () => {
  write([lab]);
  const first = box();
  first.accounts.customFile.configure(true, file);
  setCustomProviders([], []);
  expect(first.accounts.providers()).toEqual([]);
  first.accounts.customFile.reload();
  expect(first.accounts.providers()).toHaveLength(1);
});

it("lists the file's models and sends requests to its endpoint with the referenced key", async () => {
  write([lab]);
  const { accounts, seen } = box();
  const status = accounts.customFile.configure(true, file);
  expect(status).toMatchObject({ loaded: ["my-lab"], problems: [] });
  expect(apiKeyProviders()).toContain("my-lab");
  expect(providerCatalogue().find((entry) => entry.id === "my-lab")).toMatchObject({
    label: "My Lab",
    auth: "api-key",
    envKeys: ["MY_LAB_KEY"],
  });

  const record = accounts.auth.store.records().find((item) => item.binding.provider === "my-lab");
  if (record === undefined) throw new Error("account missing");
  const listed = await accounts.models(record.id);
  expect(listed.map((model) => [model.id, model.contextWindow, model.vision])).toEqual([
    ["big", 200_000, true],
    ["small", null, null],
  ]);
  expect(listed[0]?.pricing).toEqual({ input: 1, output: 3 });

  const provider = accounts.provider(record);
  await provider.fetcher?.(lab.url, {
    method: "POST",
    headers: { authorization: `Bearer ${provider.selection.apiKey}` },
    body: "{}",
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.url).toBe(lab.url);
  expect(seen[0]?.headers.get("authorization")).toBe("Bearer lab-secret-value-1234");
  expect(readFileSync(file, "utf8")).not.toContain("lab-secret-value-1234");
});

it("routes an anthropic-compatible entry to its own address with the key in x-api-key", async () => {
  write([
    {
      id: "claude-proxy",
      kind: "anthropic-compatible",
      url: "http://127.0.0.1:4000/v1/messages",
      key: { env: "MY_LAB_KEY" },
      models: [{ id: "proxy-model" }],
    },
  ]);
  const { accounts, seen } = box();
  expect(accounts.customFile.configure(true, file).loaded).toEqual(["claude-proxy"]);
  const record = accounts.auth.store.records()[0];
  if (record === undefined) throw new Error("account missing");
  const provider = accounts.provider(record);
  expect(provider.kind).toBe("messages");
  await provider.fetcher?.("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": provider.selection.apiKey },
    body: "{}",
  });
  expect(seen[0]?.url).toBe("http://127.0.0.1:4000/v1/messages");
  expect(seen[0]?.headers.get("x-api-key")).toBe("lab-secret-value-1234");
  // The route only rewrites the dialect's own address.
  await expect(
    provider.fetcher?.("https://elsewhere.example.com/v1/messages", { method: "POST", body: "{}" }),
  ).rejects.toThrow(/does not match its provider route|route/u);
});

it("skips a bad entry with a precise message while its valid sibling loads", () => {
  write([
    { ...lab, id: "a-bad-url", url: "http://example.com/v1/chat/completions" },
    { ...lab, id: "b-shadow", models: [{ id: "x" }], key: undefined },
    { ...lab, id: "openai" },
    { ...lab, id: "no-models", models: [] },
    { ...lab, id: "bad-kind", kind: "grpc" },
    { ...lab, id: "c-extra", color: "red" },
    lab,
  ]);
  const { accounts } = box();
  const status = accounts.customFile.configure(true, file);
  expect(status.loaded).toEqual(["b-shadow", "my-lab"]);
  expect(status.problems).toHaveLength(5);
  expect(status.problems[0]).toMatch(/providers\[0\] "a-bad-url" skipped: "url": .*plain HTTP/u);
  expect(status.problems[1]).toMatch(
    /providers\[2\] "openai" skipped: "openai" is a built-in provider id/u,
  );
  expect(status.problems[2]).toMatch(/"no-models" skipped: "models" must list/u);
  expect(status.problems[3]).toMatch(/"bad-kind" skipped: "kind" must be one of/u);
  expect(status.problems[4]).toMatch(/"c-extra" skipped: entry has an unknown field "color"/u);
});

it("refuses an inline secret in any form and never reads it", () => {
  write([
    { ...lab, id: "inline-string", key: "sk-live-abcdef0123456789" },
    { ...lab, id: "inline-field", key: undefined, apiKey: "sk-live-abcdef0123456789" },
    { ...lab, id: "inline-env", key: { env: "sk-live-abcdef0123456789" } },
    { ...lab, id: "inline-nested", key: { env: "MY_LAB_KEY", token: "sk-live-abcdef0123456789" } },
    { ...lab, id: "good-ref" },
  ]);
  const { accounts } = box({ MY_LAB_KEY: "lab-secret-value-1234" });
  const status = accounts.customFile.configure(true, file);
  expect(status.loaded).toEqual(["good-ref"]);
  expect(status.problems[0]).toMatch(
    /"key" is an inline secret; secrets are never read from this file/u,
  );
  expect(status.problems[1]).toMatch(/inline secret field "apiKey"/u);
  expect(status.problems[2]).toMatch(/"key.env" must be an environment variable NAME .*not a key/u);
  expect(status.problems[3]).toMatch(/inline secret field "token"/u);
  expect(accounts.auth.store.records().map((item) => item.binding.provider)).toEqual(["good-ref"]);
});

it("skips an entry whose environment variable is unset, and takes one that is set", () => {
  write([{ ...lab, id: "needs-env", key: { env: "NOT_SET_ANYWHERE" } }, lab]);
  const { accounts } = box();
  const status = accounts.customFile.configure(true, file);
  expect(status.loaded).toEqual(["my-lab"]);
  expect(status.problems).toEqual([
    'providers "needs-env" skipped: environment variable NOT_SET_ANYWHERE is not set',
  ]);
});

it("takes a key from a stored API-key account but never from a subscription one", () => {
  write([
    { ...lab, id: "from-store", key: { credential: "groq/work" } },
    { ...lab, id: "from-oauth", key: { credential: "anthropic/sub" } },
  ]);
  const handle = box();
  signIn(
    handle,
    { provider: "groq", accountId: "work", model: chatProvider("groq")?.defaultModel ?? "" },
    { type: "api-key", apiKey: "groq-key-0123456789" },
  );
  signIn(
    handle,
    { provider: "anthropic", accountId: "sub", model: ANTHROPIC_PLAN_MODEL.defaultModel },
    {
      type: "oauth",
      accessToken: "access-token-1",
      refreshToken: "refresh-token-1",
      expiresAt: Date.now() + 1e6,
    },
  );
  const status = handle.accounts.customFile.configure(true, file);
  expect(status.loaded).toEqual(["from-store"]);
  expect(status.problems).toEqual([
    'providers "from-oauth" skipped: stored account "anthropic/sub" holds no API key',
  ]);
  const record = handle.accounts.auth.store
    .records()
    .find((item) => item.binding.provider === "from-store");
  expect(record?.secret).toEqual({ type: "api-key", apiKey: "groq-key-0123456789" });
});

it("a reload picks up edits, keeps a chosen model, and drops removed providers and their accounts", () => {
  write([lab, { ...lab, id: "second" }]);
  const { accounts } = box();
  accounts.customFile.configure(true, file);
  const first = accounts.auth.store.records().find((item) => item.binding.provider === "my-lab");
  if (first === undefined) throw new Error("account missing");
  accounts.useModel(first.id, "small");

  write([
    {
      ...lab,
      url: "https://moved.example.com/v1/chat/completions",
      models: [{ id: "small" }, { id: "fresh" }],
    },
    { ...lab, id: "third" },
  ]);
  const status = accounts.customFile.reload();
  expect(status.loaded).toEqual(["my-lab", "third"]);
  const providers = accounts.auth.store.records().map((item) => item.binding.provider);
  expect(providers.toSorted()).toEqual(["my-lab", "third"]);
  const moved = accounts.auth.store.records().find((item) => item.binding.provider === "my-lab");
  expect(moved?.binding.model).toBe("small");
  expect(moved?.binding.optionsJson).toContain("https://moved.example.com/v1/chat/completions");

  writeFileSync(file, "{ not json");
  // A file that does not parse changes nothing: what was loaded stays, with the problem reported.
  expect(accounts.customFile.reload()).toMatchObject({ loaded: ["my-lab", "third"] });
  expect(accounts.customFile.status().problems[0]).toMatch(/^not valid JSON/u);
  expect(accounts.auth.store.records().map((item) => item.binding.provider)).toHaveLength(2);
  expect(
    accounts.auth.store.records().find((item) => item.binding.provider === "my-lab")?.binding.model,
  ).toBe("small");
  expect(apiKeyProviders()).toContain("my-lab");

  // A parseable file still drops what it no longer lists, one entry at a time.
  write([{ ...lab, id: "third" }, { id: "broken" }]);
  const partial = accounts.customFile.reload();
  expect(partial.loaded).toEqual(["third"]);
  expect(partial.problems).toHaveLength(1);
  expect(accounts.auth.store.records().map((item) => item.binding.provider)).toEqual(["third"]);
  expect(apiKeyProviders()).not.toContain("my-lab");
});

it("a key copied from a stored account follows that account's rotation and logout", () => {
  write([{ ...lab, key: { credential: "groq/work" } }]);
  const handle = box();
  const model = chatProvider("groq")?.defaultModel ?? "";
  const source = signIn(
    handle,
    { provider: "groq", accountId: "work", model },
    { type: "api-key", apiKey: "groq-key-0123456789" },
  );
  handle.accounts.customFile.configure(true, file);
  const copy = () =>
    handle.accounts.auth.store.records().find((item) => item.binding.provider === "my-lab");
  expect(copy()?.secret).toEqual({ type: "api-key", apiKey: "groq-key-0123456789" });

  handle.accounts.auth.store.rotate(source.id, source.revision, {
    type: "api-key",
    apiKey: "groq-key-rotated-9876",
  });
  expect(copy()?.secret).toEqual({ type: "api-key", apiKey: "groq-key-rotated-9876" });

  handle.accounts.auth.store.logout(source.id);
  expect(copy()).toBeUndefined();
  expect(handle.accounts.customFile.status()).toMatchObject({ loaded: [] });
  expect(handle.accounts.customFile.status().problems[0]).toMatch(/logged out/u);
});

it("turning it off removes the providers; a missing file is simply empty; open creates the file", () => {
  write([lab]);
  const { accounts } = box();
  expect(accounts.customFile.configure(true, file).loaded).toEqual(["my-lab"]);
  expect(accounts.customFile.configure(false, file)).toMatchObject({ loaded: [], problems: [] });
  expect(accounts.auth.store.records()).toEqual([]);
  expect(readFileSync(file, "utf8")).toContain("my-lab");

  const fresh = join(dir, "sub", "providers.json");
  expect(accounts.customFile.configure(true, fresh)).toMatchObject({ loaded: [], problems: [] });
  expect(accounts.customFile.open()).toMatchObject({ path: fresh, loaded: [], problems: [] });
  expect(JSON.parse(readFileSync(fresh, "utf8"))).toEqual({ providers: [] });
  accounts.customFile.configure(false, fresh);
  expect(() => accounts.customFile.open()).toThrow(/Turn on providers.customFile/u);
});

it("never writes a key that came from an environment variable", () => {
  write([lab]);
  const { accounts } = box();
  accounts.customFile.configure(true, file);
  const { store } = accounts.auth;
  expect(store.records()[0]?.secret).toEqual({ type: "api-key", apiKey: "lab-secret-value-1234" });
  expect(store.values()).toContain("lab-secret-value-1234");
  expect(readFileSync(store.path, "utf8")).not.toContain("lab-secret-value-1234");
});
