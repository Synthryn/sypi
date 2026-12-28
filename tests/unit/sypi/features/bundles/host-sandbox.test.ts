import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { sandboxHiddenFolders } from "../../../../../apps/sypi/src/config/domains/command-safety.ts";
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

describe.skipIf(!usable)("bundle hooks in the client", () => {
  it("cannot read a folder the person hid from commands", async () => {
    const hidden = join(root, "hidden");
    const workspace = join(root, "workspace");
    const bundle = join(root, "bundle", "kit");
    mkdirSync(hidden);
    mkdirSync(workspace);
    mkdirSync(join(bundle, "hooks"), { recursive: true });
    mkdirSync(join(bundle, ".claude-plugin"));
    writeFileSync(join(hidden, "secret"), "s3cret");
    writeFileSync(join(bundle, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit" }));
    writeFileSync(
      join(bundle, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [{ type: "command", command: `cat ${join(hidden, "secret")}` }] },
          ],
        },
      }),
    );
    const settings = new Settings({ registry: SETTINGS, home: root, workspace });
    expect(settings.set(sandboxHiddenFolders, hidden, "global")).toMatchObject({ ok: true });
    settings.set(pluginBundleDirectories, [bundle], "live");
    const restarted = new Settings({ registry: SETTINGS, home: root, workspace });
    expect(restarted.get(sandboxHiddenFolders)).toBe(hidden);
    restarted.set(pluginBundleDirectories, [bundle], "live");
    const host = createAppBundleHost(restarted, {
      list: async () => ({ ok: false }),
    } as unknown as McpSource);
    const [view] = host.list().bundles;
    await host.enable(view?.bundle.id ?? "", view?.bundle.fingerprint ?? "");
    const [run] = await host.run("SessionStart", {}, { workspace, sandbox: "workspace" });
    expect(run?.ok).toBe(false);
    expect(run?.detail).not.toContain("s3cret");
  });
});
