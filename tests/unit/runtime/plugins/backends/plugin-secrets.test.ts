import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PluginSecrets } from "../../../../../packages/runtime/src/plugins/backends/plugin-secrets.ts";

const key = (secretId: string, name: string) => ({
  origin: "local:db",
  packageId: "database",
  secretId,
  name,
});

it("keeps one value per package, secret and name, lists names, and clears", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-secrets-"));
  mkdirSync(join(root, "workspace"));
  try {
    const secrets = new PluginSecrets(join(root, "state"), join(root, "workspace"));
    expect(secrets.get(key("password", "app"))).toBeUndefined();
    secrets.set(key("password", "app"), "hunter2");
    secrets.set(key("password", "warehouse"), "s3cret");
    secrets.set({ ...key("password", "app"), packageId: "other" }, "not-mine");
    expect(secrets.get(key("password", "app"))).toBe("hunter2");
    expect(secrets.names("local:db", "database", "password")).toEqual(["app", "warehouse"]);
    secrets.set(key("password", "app"), "rotated");
    expect(secrets.get(key("password", "app"))).toBe("rotated");
    secrets.clear(key("password", "app"));
    expect(secrets.get(key("password", "app"))).toBeUndefined();
    expect(secrets.names("local:db", "database", "password")).toEqual(["warehouse"]);
    expect(secrets.get({ ...key("password", "app"), packageId: "other" })).toBe("not-mine");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("refuses a value that cannot travel in an environment variable", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-secrets-"));
  mkdirSync(join(root, "workspace"));
  try {
    const secrets = new PluginSecrets(join(root, "state"), join(root, "workspace"));
    expect(() => secrets.set(key("password", "app"), "abc")).toThrow("invalid plugin secret");
    expect(() => secrets.set(key("password", "app"), "line\nbreak")).toThrow(
      "invalid plugin secret",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
