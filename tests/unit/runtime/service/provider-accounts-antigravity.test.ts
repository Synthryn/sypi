import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CredentialStore } from "../../../../packages/runtime/src/providers/_shared/credentials.ts";
import {
  ProviderAccounts,
  providerCatalogue,
} from "../../../../packages/runtime/src/service/provider-accounts.ts";

const FAKE = fileURLToPath(new URL("../acp/fake-agent.fixture.mjs", import.meta.url));
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function directories() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-antigravity-accounts-"));
  roots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  return { root, state, workspace };
}

/** Puts a scripted agent where the managed install would have put Google's. */
function installAgent(state: string, config: object): void {
  const install = join(state, "agents", "antigravity");
  mkdirSync(join(install, "1.0.0"), { recursive: true });
  const program = join(install, "1.0.0", "agent.sh");
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$1"\n`);
  chmodSync(program, 0o755);
  writeFileSync(
    join(install, "install.json"),
    JSON.stringify({
      version: "1.0.0",
      cmd: "./agent.sh",
      args: [JSON.stringify(config)],
      sha256: "0".repeat(64),
      sourceUrl: "https://dl.google.com/agent.zip",
    }),
  );
}

const never: typeof fetch = () => Promise.reject(new Error("no network was expected"));

describe("signing in to Antigravity", () => {
  it("relays the agent's own sign-in, keeps no Google credential, and takes the plan's first model", async () => {
    const { root, state, workspace } = directories();
    const authLog = join(root, "auth.log");
    installAgent(state, {
      authLog,
      authMethods: [
        { id: "api-key", name: "Key" },
        { id: "oauth-personal", name: "Google" },
      ],
      models: [
        { modelId: "gemini-plan-a", name: "Gemini Plan A" },
        { modelId: "gemini-plan-b", name: "Gemini Plan B" },
      ],
    });
    const accounts = new ProviderAccounts(state, workspace, never, undefined, {});
    const { signIns } = accounts.agent("antigravity");
    const begun = await signIns.begin("ui", {
      provider: "antigravity",
      accountId: "me",
      model: "default",
      optionsJson: "",
    });
    expect(begun.loginId).toMatch(/\S/u);
    await signIns.finish("ui", begun.loginId, (account, model) =>
      accounts.saveAgentAccount(account, model),
    );

    expect(readFileSync(authLog, "utf8")).toBe("oauth-personal\n");
    const [account] = accounts.auth.accounts();
    expect(account).toMatchObject({
      provider: "antigravity",
      accountId: "me",
      model: "gemini-plan-a",
      billing: "subscription",
    });
    // SyPi holds a placeholder, never a token of Google's.
    expect(accounts.auth.store.records().map((record) => record.secret.type)).toEqual(["api-key"]);
    const [provider] = accounts.providers();
    expect(provider).toMatchObject({
      kind: "acp",
      selection: { accountId: "me", model: "gemini-plan-a" },
    });
    expect((await accounts.models(account?.id ?? "")).map((model) => model.id)).toEqual([
      "gemini-plan-a",
      "gemini-plan-b",
    ]);
  });

  it("refuses a sign-in the agent only offers another way, instead of guessing", async () => {
    const { state, workspace } = directories();
    installAgent(state, { authMethods: [{ id: "api-key", name: "Key" }] });
    const accounts = new ProviderAccounts(state, workspace, never, undefined, {});
    const { signIns } = accounts.agent("antigravity");
    const begun = await signIns.begin("ui", {
      provider: "antigravity",
      accountId: "me",
      model: "default",
      optionsJson: "",
    });
    await expect(
      signIns.finish("ui", begun.loginId, (account, model) =>
        accounts.saveAgentAccount(account, model),
      ),
    ).rejects.toThrow("offers no oauth-personal sign-in");
    expect(accounts.auth.accounts()).toEqual([]);
  });

  it("takes no pasted key and no account options", () => {
    const { state, workspace } = directories();
    const accounts = new ProviderAccounts(state, workspace, never, undefined, {});
    const input = { provider: "antigravity", accountId: "me", model: "m", optionsJson: "" };
    expect(() => accounts.saveCredential(input, "AIza-synthetic")).toThrow("takes no pasted key");
    expect(() => accounts.binding({ ...input, optionsJson: "{}" })).toThrow(
      "takes no account options",
    );
  });
});

describe("accounts of the earlier Antigravity provider", () => {
  it("removes them with the Google credentials they held, says so, and switches nothing", () => {
    const { state, workspace } = directories();
    const earlier = new CredentialStore(state, workspace);
    earlier.save(
      {
        provider: "google-antigravity",
        accountId: "project-1",
        model: "gemini-3.1-pro-low",
        kind: "generate-content",
      },
      {
        type: "oauth",
        accessToken: "ya29.synthetic-access-token",
        refreshToken: "1//0synthetic-refresh-token",
        expiresAt: Date.now() + 3_600_000,
      },
    );
    const accounts = new ProviderAccounts(state, workspace, never, undefined, {});
    expect(accounts.auth.store.records()).toEqual([]);
    expect(accounts.providers()).toEqual([]);
    const notice = accounts.legacyNotice();
    expect(notice).toHaveLength(1);
    expect(notice[0]).toMatch(/removed, with those credentials, and nothing was switched/u);
    const entry = providerCatalogue(notice).find((item) => item.id === "antigravity");
    expect(entry?.quirks[0]).toBe(notice[0]);
    // The notice stays through restarts until the person signs in to the new provider on purpose.
    expect(new ProviderAccounts(state, workspace, never, undefined, {}).legacyNotice()).toEqual(
      notice,
    );
    accounts.saveAgentAccount(
      { provider: "antigravity", accountId: "me", model: "default", optionsJson: "" },
      "gemini-plan-a",
    );
    expect(accounts.legacyNotice()).toEqual([]);
  });

  it("says nothing when there was nothing to retire", () => {
    const { state, workspace } = directories();
    expect(new ProviderAccounts(state, workspace, never, undefined, {}).legacyNotice()).toEqual([]);
  });
});
