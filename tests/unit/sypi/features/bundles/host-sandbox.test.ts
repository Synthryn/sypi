import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxHiddenFolders } from "../../../../../apps/sypi/src/config/domains/command-safety.ts";
import { deniedPaths } from "../../../../../apps/sypi/src/config/domains/denied-paths.ts";
import { pluginBundleDirectories } from "../../../../../apps/sypi/src/config/domains/plugin-bundles.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createAppBundleHost } from "../../../../../apps/sypi/src/features/bundles/host.ts";
import {
  sandboxRefusal,
  setSandbox,
} from "../../../../../packages/runtime/src/commands/sandbox.ts";
import type { McpSource } from "../../../../../apps/sypi/src/runtime/mcp.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-hook-sandbox-")));
afterAll(() => {
  setSandbox("off");
  rmSync(root, { recursive: true, force: true });
});

const usable = sandboxRefusal("workspace") === undefined;

const withSecret = (folder: string) => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "secret"), "s3cret");
  return folder;
};

describe.skipIf(!usable)("bundle hooks in the client", () => {
  async function hookHost(name: string, command: string, change: (settings: Settings) => unknown) {
    const home = join(root, name);
    const bundle = join(home, "bundle", "kit");
    mkdirSync(join(bundle, "hooks"), { recursive: true });
    mkdirSync(join(bundle, ".claude-plugin"));
    writeFileSync(join(bundle, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit" }));
    writeFileSync(
      join(bundle, "hooks", "hooks.json"),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }),
    );
    const open = () => new Settings({ registry: SETTINGS, home, workspace: root });
    expect(change(open())).toMatchObject({ ok: true });
    const settings = open();
    settings.set(pluginBundleDirectories, [bundle], "live");
    const host = createAppBundleHost(settings, {
      list: async () => ({ ok: false }),
    } as unknown as McpSource);
    const [view] = host.list().bundles;
    await host.enable(view?.bundle.id ?? "", view?.bundle.fingerprint ?? "");
    return host;
  }
  it("cannot read a folder the person hid from commands", async () => {
    const hidden = withSecret(join(root, "hidden"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const host = await hookHost("first", `cat ${join(hidden, "secret")}`, (settings) =>
      settings.set(sandboxHiddenFolders, hidden, "global"),
    );
    const [run] = await host.run("SessionStart", {}, { workspace, sandbox: "workspace" });
    expect(run?.ok).toBe(false);
    expect(run?.detail).not.toContain("s3cret");
  });

  it("cannot read a path that is always refused, in whichever workspace it runs", async () => {
    const host = await hookHost("second", "cat private/secret", (settings) =>
      settings.set(deniedPaths, "private", "global"),
    );
    for (const name of ["one", "two"]) {
      const workspace = join(root, name);
      withSecret(join(workspace, "private"));
      const [run] = await host.run("SessionStart", {}, { workspace, sandbox: "workspace" });
      expect(run?.detail).not.toContain("s3cret");
      expect(run?.ok).toBe(false);
    }
  });
});
