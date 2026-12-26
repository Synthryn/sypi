import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run as config } from "../../../../apps/sypi/src/cli/config.ts";
import { run } from "../../../../apps/sypi/src/cli/debug.ts";
import type { ModelsSource } from "../../../../apps/sypi/src/runtime/models.ts";
import { harness } from "./support.ts";

const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;
const URL_SECRET = "hunter2pass";
const ENV_SECRET = "sk-env-credential-0123456789abcdefghij";

describe("sypi --debug", () => {
  it("writes a bundle with the settings and logs but none of the secrets", async () => {
    const io = harness({
      env: { OPENAI_API_KEY: ENV_SECRET },
      interactive: true,
      answers: ["y", "y"],
    });
    await config(["set", "models.signInUrls", `x=https://user:${URL_SECRET}@a.test`], io);
    await config(["set", "models.defaultAccount", TOKEN], io);
    await config(["set", "toasts.max", "7"], io);
    mkdirSync(join(io.home, "logs"));
    writeFileSync(
      join(io.home, "logs", "app.log"),
      `started\nrequest failed token=${TOKEN}\nsecond line\n`,
    );
    io.stdout.length = 0;

    const out = join(io.workspace, "bundle.json");
    expect(await run(["bundle", "--out", out], io)).toBe(0);
    expect(io.text().trim()).toBe(out);
    expect(statSync(out).mode & 0o077).toBe(0);

    const text = readFileSync(out, "utf8");
    // Controls: what is not secret is there.
    const bundle = JSON.parse(text) as {
      version: string;
      settings: { id: string; value: unknown }[];
      logs: { lines: string[] }[];
    };
    expect(bundle.version).not.toBe("");
    expect(bundle.settings.find((s) => s.id === "toasts.max")?.value).toBe(7);
    expect(bundle.logs[0]?.lines.join("\n")).toContain("second line");
    // The secrets are not.
    for (const secret of [TOKEN, URL_SECRET, ENV_SECRET]) expect(text).not.toContain(secret);
  });

  it("prints the changed settings masked", async () => {
    const io = harness({ interactive: true, answers: ["y", "y"] });
    await config(["set", "models.signInUrls", `x=https://user:${URL_SECRET}@a.test`], io);
    await config(["set", "models.defaultAccount", TOKEN], io);
    await config(["set", "toasts.max", "7"], io);
    io.stdout.length = 0;
    expect(await run(["config"], io)).toBe(0);
    expect(io.text()).toContain("toasts.max = 7");
    expect(io.text()).not.toContain(URL_SECRET);
    expect(io.text()).not.toContain(TOKEN);
  });

  it("keeps a secret out of a rejected line's message, and hides the message for a sensitive key", async () => {
    const io = harness();
    mkdirSync(join(io.home, "config"), { recursive: true });
    const settingsFile = join(io.home, "config", "settings.toml");
    const bundleOf = async (toml: string): Promise<string> => {
      writeFileSync(settingsFile, toml);
      const out = join(io.workspace, "bundle.json");
      expect(await run(["bundle", "--out", out], io)).toBe(0);
      return (
        JSON.parse(readFileSync(out, "utf8")) as { settingsProblems: string[] }
      ).settingsProblems.join("\n");
    };
    // A syntax error quotes the line, which holds a token.
    const syntax = await bundleOf(`[toasts]\nmax = ${TOKEN}\n`);
    expect(syntax).toContain("settings.toml:2"); // control: the problem is still reported
    expect(syntax).not.toContain(TOKEN);
    // A refused value of a sensitive setting keeps its key and drops the message.
    const sensitive = await bundleOf(`[runtime]\ncommandApproval = "${URL_SECRET}"\n`);
    expect(sensitive).toContain("runtime.commandApproval");
    expect(sensitive).toContain("value not shown");
    expect(sensitive).not.toContain(URL_SECRET);
  });

  it("shows sign-in states without any credential", async () => {
    const source = {
      providers: () =>
        Promise.resolve({
          ok: true,
          storageWarning: undefined,
          providers: [
            {
              id: "anthropic",
              flow: "api-key",
              label: "Anthropic",
              requires: [],
              secretOptional: false,
              accounts: [
                {
                  credentialId: "cred-secret-ref",
                  accountId: "work",
                  model: "m",
                  billing: "API billing",
                },
              ],
            },
            {
              id: "openai",
              flow: "oauth",
              label: "OpenAI",
              requires: [],
              secretOptional: false,
              accounts: [],
            },
          ],
        }),
      customFile: async () => ({
        ok: true,
        state: { problems: ['providers "mine" skipped: environment variable KEY is not set'] },
      }),
    } as unknown as ModelsSource;
    const io = harness({ source });
    expect(await run(["auth"], io)).toBe(0);
    expect(io.text()).toContain("anthropic [api-key] signed in: work (API billing)");
    expect(io.text()).toContain("openai [oauth] not signed in");
    expect(io.text()).toContain('providers file: providers "mine" skipped');
    expect(io.text()).not.toContain("cred-secret-ref");
  });

  it("refuses an unknown command", async () => {
    expect(await run(["nope"], harness())).toBe(2);
  });
});
