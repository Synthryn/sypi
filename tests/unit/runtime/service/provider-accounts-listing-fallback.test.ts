import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, afterAll } from "vitest";
import { chatProvider } from "../../../../packages/runtime/src/providers/registry.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The model ids a signed-in `provider` account lists when every request fails. */
async function listed(provider: string, fetcher: typeof fetch): Promise<string[]> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-listing-fallback-"));
  temporaryRoots.push(root);
  for (const dir of ["state", "workspace"]) mkdirSync(join(root, dir), { mode: 0o700 });
  const accounts = new ProviderAccounts(join(root, "state"), join(root, "workspace"), fetcher);
  const model = chatProvider(provider)?.defaultModel ?? "";
  const saved = accounts.saveCredential(
    { provider, accountId: "a", model, optionsJson: "" },
    "sk-key-0123456789",
  );
  return (await accounts.models(saved.id)).map((entry) => entry.id);
}

it("lists the catalog's models for a host that cannot be reached", async () => {
  const ids = await listed("groq", () => Promise.reject(new TypeError("fetch failed")));
  expect(ids).toContain(chatProvider("groq")?.defaultModel);
});

it("lists the catalog's models for a host with no listing endpoint", async () => {
  const ids = await listed("cline-pass", () => Promise.reject(new TypeError("fetch failed")));
  expect(ids).toContain(chatProvider("cline-pass")?.defaultModel);
});
