import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pluginBundleDirectories } from "../../../../../apps/sypi/src/config/domains/plugin-bundles.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createAppBundleHost } from "../../../../../apps/sypi/src/features/bundles/host.ts";
import { inMemoryMcp } from "../../../../../apps/sypi/src/runtime/mcp.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-guest-bundles-")));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("leaves the saved MCP servers of someone else's runtime alone when a bundle is switched there", async () => {
  const folder = join(root, "kit");
  mkdirSync(join(folder, ".claude-plugin"), { recursive: true });
  writeFileSync(join(folder, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit" }));
  writeFileSync(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { files: { command: process.execPath } } }),
  );
  const settings = new Settings({ registry: SETTINGS, home: join(root, "home"), workspace: root });
  settings.set(pluginBundleDirectories, [folder], "live");
  const mcp = inMemoryMcp([]);
  const saved = async () => {
    const listed = await mcp.list();
    return listed.ok ? listed.servers.map(({ name }) => name) : [];
  };
  const theirs = createAppBundleHost(settings, mcp, undefined);
  const mine = createAppBundleHost(settings, mcp, undefined, true);
  const { id, fingerprint } = theirs.list().bundles[0]?.bundle ?? { id: "", fingerprint: "" };

  expect(await mine.enable(id, fingerprint)).toMatchObject({
    ok: false,
    reason: expect.stringContaining("start SyPi without --connect"),
  });
  expect(await saved()).toEqual([]);

  expect(await theirs.enable(id, fingerprint)).toEqual({ ok: true });
  expect(await mine.disable(id)).toEqual({ ok: true });
  expect(await saved()).toEqual(["kit: files"]);
  settings.close();
});
