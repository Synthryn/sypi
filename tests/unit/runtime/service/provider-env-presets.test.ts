import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setCustomProviders } from "../../../../packages/runtime/src/providers/custom-file/state.ts";
import { setup } from "./host-accounts-fixtures.ts";

let dir = "";
let file = "";
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "sypi-presets-"));
  file = join(dir, "providers.json");
});
afterEach(() => {
  setCustomProviders([], []);
  rmSync(dir, { recursive: true, force: true });
});

const load = (providers: unknown[], env: NodeJS.ProcessEnv) => {
  writeFileSync(file, JSON.stringify({ providers }));
  const box = setup(() => new Response("{}"), env);
  return { box, status: box.accounts.customFile.configure(true, file) };
};

const input = (provider: string, optionsJson = "") => ({
  provider,
  accountId: "env",
  model: "m",
  optionsJson,
});

it("takes the new alias variables as the provider's key", () => {
  const { accounts } = setup(() => new Response("{}"), {
    MODAL_PROXY_TOKEN: "modal-proxy-token-0123",
    LLAMA_CPP_API_KEY: "llama-cpp-key-0123456",
    DEEPINFRA_API_KEY: "deepinfra-key-0123456",
    STEPFUN_API_KEY: "stepfun-key-012345678",
    GMI_API_KEY: "gmi-key-0123456789012",
  });
  const key = (provider: string, optionsJson?: string) => {
    const { secret } = accounts.saveCredential(input(provider, optionsJson), "");
    return secret.type === "api-key" ? secret.apiKey : "";
  };
  expect(key("modal", JSON.stringify({ route: { host: "acme--llm-serve.modal.run" } }))).toBe(
    "modal-proxy-token-0123",
  );
  expect(key("llama-cpp")).toBe("llama-cpp-key-0123456");
  expect(key("deepinfra")).toBe("deepinfra-key-0123456");
  expect(key("stepfun")).toBe("stepfun-key-012345678");
  expect(key("gmi-cloud")).toBe("gmi-key-0123456789012");
});

it("resolves a chat preset to its route and sends the key as a bearer", async () => {
  const { box, status } = load([{ preset: "helmcode" }], {
    HELMCODE_API_KEY: "helm-secret-0123456",
  });
  expect(status).toMatchObject({ loaded: ["helmcode"], problems: [] });
  const record = box.accounts.auth.store.records()[0];
  if (record === undefined) throw new Error("account missing");
  const provider = box.accounts.provider(record);
  await provider.fetcher?.("https://api.helmcode.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${provider.selection.apiKey}` },
    body: "{}",
  });
  expect(box.seen[0]?.url).toBe("https://api.helmcode.com/v1/chat/completions");
  expect(box.seen[0]?.headers.get("authorization")).toBe("Bearer helm-secret-0123456");
  expect(record.binding.model).toBe("deepseek-v4-flash");
});

it("routes a responses preset to its own address and lets the entry override the preset", async () => {
  const { box, status } = load(
    [
      { preset: "abliteration" },
      {
        preset: "otari",
        id: "otari-eu",
        url: "https://otari.example.eu/api/v1/chat/completions",
        models: [{ id: "x/y" }],
      },
    ],
    { ABLITERATION_API_KEY: "ablit-secret-0123456", OTARI_API_KEY: "otari-secret-0123456" },
  );
  expect(status).toMatchObject({ loaded: ["abliteration", "otari-eu"], problems: [] });
  const [first, second] = box.accounts.auth.store.records();
  if (first === undefined || second === undefined) throw new Error("account missing");
  const ablit = box.accounts.provider(first);
  expect(ablit.kind).toBe("responses");
  await ablit.fetcher?.("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${ablit.selection.apiKey}` },
    body: "{}",
  });
  expect(box.seen[0]?.url).toBe("https://api.abliteration.ai/v1/responses");
  expect(box.seen[0]?.headers.get("authorization")).toBe("Bearer ablit-secret-0123456");
  expect(box.accounts.provider(second).selection.model).toBe("x/y");
});

it("refuses an unknown preset and skips a preset whose key variable is unset", () => {
  const { status } = load([{ preset: "nope" }, { preset: "firepass" }], {});
  expect(status.loaded).toEqual([]);
  expect(status.problems[0]).toMatch(/providers\[0\].*"preset" must be one of/u);
  expect(status.problems[1]).toMatch(/providers "firepass" skipped: .*FIREPASS_API_KEY/u);
});
