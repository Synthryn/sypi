import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";

function accounts(env: NodeJS.ProcessEnv) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-env-token-"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const make = (e: NodeJS.ProcessEnv) =>
    new ProviderAccounts(join(root, "state"), join(root, "workspace"), fetch, undefined, e);
  return make(env).auth.store;
}

describe("plan access tokens from the environment", () => {
  it("become the env account of each plan", () => {
    const store = accounts({
      ANTHROPIC_OAUTH_TOKEN: "sk-ant-oat-token-value-1234",
      OPENAI_CODEX_OAUTH_TOKEN: "codex-access-token-value-1234",
    });
    const held = store.records().map((r) => [r.binding.provider, r.binding.accountId]);
    expect(held.toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      ["anthropic", "env"],
      ["openai-codex", "env"],
    ]);
  });

  it("leaves the store empty when no variable is set", () => {
    expect(accounts({}).records()).toEqual([]);
  });
});
