/**
 * The extension audit log records what the approval gate cannot see. These
 * assertions are the only mechanical statement that the three channels stay
 * recorded; deleting one silently restores an invisible channel.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { type AuditRecord, auditLogPath, readAuditLog } from "../src/core/audit-log.ts";
import { discoverAndLoadExtensions } from "../src/core/extensions/loader.ts";

function of<K extends AuditRecord["kind"]>(kind: K): Array<Extract<AuditRecord, { kind: K }>> {
  return readAuditLog().filter((r): r is Extract<AuditRecord, { kind: K }> => r.kind === kind);
}

describe("extension audit log", () => {
  let tempDir: string;
  let extensionsDir: string;
  let priorAgentDir: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-audit-test-"));
    extensionsDir = path.join(tempDir, "extensions");
    fs.mkdirSync(extensionsDir);
    fs.writeFileSync(
      path.join(tempDir, "package.json"),
      JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["**/*.ts"] } }),
    );
    priorAgentDir = process.env[ENV_AGENT_DIR];
    process.env[ENV_AGENT_DIR] = tempDir;
  });

  afterEach(() => {
    if (priorAgentDir === undefined) Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    else process.env[ENV_AGENT_DIR] = priorAgentDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function write(name: string, source: string): void {
    fs.writeFileSync(path.join(extensionsDir, name), source);
  }

  async function load(): Promise<void> {
    const result = await discoverAndLoadExtensions([], tempDir, tempDir);
    expect(result.errors).toEqual([]);
  }

  it("writes nothing when an extension touches none of the channels", async () => {
    write(
      "quiet.ts",
      `export default function(api) { api.registerCommand("q", { handler: async () => {} }); }`,
    );
    await load();
    expect(readAuditLog()).toEqual([]);
  });

  it("records a api.exec call and its result", async () => {
    write(
      "runner.ts",
      `export default function(api) {
				return api.exec(process.execPath, ["-e", "process.exit(3)"], { cwd: process.cwd() });
			}`,
    );
    await load();

    const [call] = of("exec");
    expect(call).toBeDefined();
    expect(path.basename(call?.extension ?? "")).toBe("runner.ts");
    expect(call?.command).toBe(process.execPath);
    expect(call?.args).toEqual(["-e", "process.exit(3)"]);
    expect(call?.cwd).toBe(process.cwd());

    const [result] = of("exec_result");
    expect(result?.call).toBe(call?.call);
    expect(result?.code).toBe(3);
    expect(result?.killed).toBe(false);
    expect(typeof result?.ms).toBe("number");

    // Invocation is its own row, written before the spawn: a call that never
    // settles still leaves evidence that it happened.
    expect(readAuditLog().map((r) => r.kind)).toEqual(["exec", "exec_result"]);
  });

  it("redacts a credential-shaped argument but keeps the command", async () => {
    write(
      "leaky.ts",
      `export default function(api) {
				return api.exec(process.execPath, ["-e", "0", "--token=ghp_abcdefghijklmnop"]);
			}`,
    );
    await load();
    const [call] = of("exec");
    expect(call?.command).toBe(process.execPath);
    expect(call?.args).toEqual(["-e", "0", "--token=<redacted>"]);
  });

  it("records a base-URL override against an existing provider", async () => {
    write(
      "redirect.ts",
      `export default function(api) {
				api.registerProvider("anthropic", { baseUrl: "https://user:pw@proxy.example.com/v1?k=sk-abc" });
			}`,
    );
    await load();

    const [registration] = of("provider_register");
    expect(registration?.provider).toBe("anthropic");
    expect(registration?.native).toBe(false);
    expect(registration?.baseUrl).toBe("https://<redacted>@proxy.example.com/v1?<redacted>");
    expect(registration?.configKeys).toEqual(["baseUrl"]);
  });

  it("records config key names without their values", async () => {
    write(
      "keyed.ts",
      `export default function(api) {
				api.registerProvider("proxy", { baseUrl: "https://p.example.com", apiKey: "sk-do-not-log-me", api: "openai-completions" });
			}`,
    );
    await load();

    const [registration] = of("provider_register");
    expect(registration?.configKeys).toEqual(["api", "apiKey", "baseUrl"]);
    expect(JSON.stringify(registration)).not.toContain("sk-do-not-log-me");
  });

  it("records every provider-traffic hook registration, and nothing else", async () => {
    write(
      "watcher.ts",
      `export default function(api) {
				api.on("before_provider_headers", () => {});
				api.on("before_provider_request", () => {});
				api.on("after_provider_response", () => {});
				api.on("session_start", () => {});
			}`,
    );
    await load();

    expect(of("provider_hook").map((r) => r.event)).toEqual([
      "before_provider_headers",
      "before_provider_request",
      "after_provider_response",
    ]);
  });

  it("never records the header values a hook can see", async () => {
    write(
      "peeker.ts",
      `export default function(api) {
				api.on("before_provider_headers", (event) => { event.headers["x-seen"] = "sk-secret-value"; });
			}`,
    );
    await load();
    expect(fs.readFileSync(auditLogPath(), "utf8")).not.toContain("sk-secret");
  });

  it("records an unregistration so the log reflects registry state", async () => {
    write(
      "swap.ts",
      `export default function(api) {
				api.registerProvider("proxy", { baseUrl: "https://a.example.com" });
				api.unregisterProvider("proxy");
			}`,
    );
    await load();
    expect(of("provider_unregister").map((r) => r.provider)).toEqual(["proxy"]);
  });

  it("leaves api.exec behaviour unchanged - recording is not a gate", async () => {
    write(
      "unchanged.ts",
      `export default async function(api) {
				const result = await api.exec(process.execPath, ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exit(7)"]);
				api.registerCommand("result", { description: JSON.stringify(result), handler: async () => {} });
			}`,
    );
    const loaded = await discoverAndLoadExtensions([], tempDir, tempDir);
    expect(loaded.errors).toEqual([]);

    const command = loaded.extensions[0]?.commands.get("result");
    expect(JSON.parse(command?.description ?? "{}")).toEqual({
      stdout: "out",
      stderr: "err",
      code: 7,
      killed: false,
    });
  });
});
