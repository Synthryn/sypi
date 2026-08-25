import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DefaultPackageManager } from "../src/core/package-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("provider auth package discovery", () => {
  it("returns owned manifest metadata without importing the declaration", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-provider-discovery-"));
    roots.push(root);
    const packageRoot = join(root, "provider-package");
    const entry = join(packageRoot, "provider.ts");
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(entry, "throw new Error('must not import during discovery')");
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({
        name: "provider-package",
        sypi: {
          extensionApi: ">=0.2 <0.3",
          providerAuth: [
            {
              provider: "example",
              name: "Example",
              modes: ["oauth"],
              entry: "provider.ts",
            },
          ],
        },
      }),
    );
    const settings = SettingsManager.inMemory();
    settings.setPackages([packageRoot]);
    const manager = new DefaultPackageManager({
      cwd: root,
      agentDir: join(root, "agent"),
      settingsManager: settings,
    });

    const resolved = await manager.resolve();
    const declarations = resolved.providerAuth;
    if (declarations === undefined) throw new Error("provider auth discovery is unavailable");

    expect(resolved.extensions).toEqual([]);
    expect(declarations).toEqual([
      expect.objectContaining({
        path: entry,
        enabled: true,
        provider: "example",
        name: "Example",
        modes: ["oauth"],
      }),
    ]);
    expect(Object.isFrozen(declarations[0]?.modes)).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "refuses a declaration symlink outside package ownership",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "sypi-provider-ownership-"));
      roots.push(root);
      const packageRoot = join(root, "provider-package");
      const outside = join(root, "outside.ts");
      mkdirSync(packageRoot, { recursive: true });
      writeFileSync(outside, "export default function() {}");
      symlinkSync(outside, join(packageRoot, "provider.ts"));
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({
          name: "provider-package",
          sypi: {
            extensionApi: ">=0.2 <0.3",
            providerAuth: [
              {
                provider: "example",
                name: "Example",
                modes: ["oauth"],
                entry: "provider.ts",
              },
            ],
          },
        }),
      );
      const settings = SettingsManager.inMemory();
      settings.setPackages([packageRoot]);
      const manager = new DefaultPackageManager({
        cwd: root,
        agentDir: join(root, "agent"),
        settingsManager: settings,
      });

      await expect(manager.resolve()).rejects.toThrow("declares an entry outside its package root");
    },
  );
});
