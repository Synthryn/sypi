import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function accounts(env: NodeJS.ProcessEnv) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-env-token-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  return new ProviderAccounts(join(root, "state"), join(root, "workspace"), fetch, undefined, env);
}

describe("plan access tokens from the environment", () => {
  it("become the env account of each plan", () => {
    const { store } = accounts({
      ANTHROPIC_OAUTH_TOKEN: "sk-ant-oat-token-value-1234",
      OPENAI_CODEX_OAUTH_TOKEN: "codex-access-token-value-1234",
    }).auth;
    const held = store.records().map((r) => `${r.binding.provider}/${r.binding.accountId}`);
    expect(held.toSorted()).toEqual(["anthropic/env", "openai-codex/env"]);
  });

  it("stay in memory when the account changes model", () => {
    const token = "sk-ant-oat-token-value-1234";
    const box = accounts({ ANTHROPIC_OAUTH_TOKEN: token });
    const id = box.auth.store.identities()[0]?.id ?? "";
    box.useModel(id, "claude-opus-4-6");
    expect(box.auth.store.get(id).binding.model).toBe("claude-opus-4-6");
    expect(box.auth.store.fromEnv(id)).toBe(true);
    const root = temporaryRoots.at(-1) ?? "";
    const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((one) =>
      one.isFile(),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files)
      expect(readFileSync(join(file.parentPath, file.name), "latin1"), file.name).not.toContain(
        token,
      );
  });

  it("come back after a restart on the model chosen last", () => {
    const env = { ANTHROPIC_OAUTH_TOKEN: "sk-ant-oat-token-value-1234" };
    const box = accounts(env);
    const root = temporaryRoots.at(-1) ?? "";
    const id = box.auth.store.identities()[0]?.id ?? "";
    const first = box.auth.store.get(id).binding.model;
    box.useModel(id, "claude-opus-4-6");
    box.useModel(id, first);
    const again = new ProviderAccounts(
      join(root, "state"),
      join(root, "workspace"),
      fetch,
      undefined,
      env,
    );
    expect(again.auth.store.get(id).binding.model).toBe(first);
  });

  it("leaves the store empty when no variable is set", () => {
    expect(accounts({}).auth.store.records()).toEqual([]);
  });
});
