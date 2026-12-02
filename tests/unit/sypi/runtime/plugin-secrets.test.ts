import { describe, expect, it } from "vitest";
import type {
  ExtensionsSource,
  InstalledExtension,
} from "../../../../apps/sypi/src/runtime/extensions.ts";
import { peerPluginSecrets } from "../../../../apps/sypi/src/runtime/plugin-secrets.ts";

const installed = (over: Partial<InstalledExtension>): InstalledExtension => ({
  id: "database",
  name: "database",
  version: "0.1.0",
  description: "",
  permissions: { mode: "required", capabilities: [] },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
  enabled: true,
  origin: "local:db",
  ...over,
});

const source = (items: InstalledExtension[]): ExtensionsSource =>
  ({
    list: () => Promise.resolve({ ok: true, installed: items, offers: [] }),
  }) as unknown as ExtensionsSource;

describe("package secrets over the runtime", () => {
  it("lists the secret settings of installed packages with the names the runtime says have a value", async () => {
    const calls: [string, object][] = [];
    const secrets = peerPluginSecrets(
      (method, params) => {
        calls.push([method, params]);
        return Promise.resolve({ names: ["app", "warehouse"] });
      },
      source([
        installed({
          displayName: "Database",
          secretSettings: [{ id: "password", label: "Password", keyed: true }],
        }),
        installed({ id: "plain", origin: "local:plain" }),
      ]),
    );
    expect(await secrets.list()).toEqual({
      ok: true,
      rows: [
        {
          origin: "local:db",
          packageId: "database",
          packageName: "Database",
          secretId: "password",
          label: "Password",
          keyed: true,
          names: ["app", "warehouse"],
        },
      ],
    });
    expect(calls).toEqual([
      [
        "client.plugin.secret.status",
        { origin: "local:db", packageId: "database", secretId: "password", name: "" },
      ],
    ]);
  });

  it("sends the typed value only to set, and reports the runtime's refusal as the reason", async () => {
    const calls: [string, object][] = [];
    const secrets = peerPluginSecrets((method, params) => {
      calls.push([method, params]);
      return method === "client.plugin.secret.clear"
        ? Promise.reject(new Error("invalid plugin secret"))
        : Promise.resolve({ names: ["app"] });
    }, source([]));
    const target = { origin: "local:db", packageId: "database", secretId: "password" };
    expect(await secrets.set(target, "app", "hunter2!")).toEqual({ ok: true, names: ["app"] });
    expect(await secrets.clear(target, "app")).toEqual({
      ok: false,
      reason: "invalid plugin secret",
    });
    // A row from the list carries labels too; the runtime refuses any key beyond the target's identity.
    const row = { ...target, packageName: "Database", label: "Password", keyed: true, names: [] };
    await secrets.set(row, "app", "hunter2!");
    expect(calls.at(-1)).toEqual([
      "client.plugin.secret.set",
      { ...target, name: "app", value: "hunter2!" },
    ]);
    calls.pop();
    expect(calls.map(([method, params]) => [method, "value" in params])).toEqual([
      ["client.plugin.secret.set", true],
      ["client.plugin.secret.clear", false],
    ]);
  });
});
