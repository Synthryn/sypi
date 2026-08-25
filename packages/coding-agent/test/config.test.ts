import { afterEach, describe, expect, test, vi } from "vitest";
import type * as ConfigModule from "../src/config.ts";

const originalBuildPackageMetadata = process.env.SYPI_BUILD_PACKAGE_METADATA;

afterEach(() => {
  if (originalBuildPackageMetadata === undefined) {
    delete process.env.SYPI_BUILD_PACKAGE_METADATA;
  } else {
    process.env.SYPI_BUILD_PACKAGE_METADATA = originalBuildPackageMetadata;
  }
  vi.resetModules();
});

async function loadConfigWithBuildMetadata(
  metadata: string | undefined,
): Promise<typeof ConfigModule> {
  if (metadata === undefined) {
    delete process.env.SYPI_BUILD_PACKAGE_METADATA;
  } else {
    process.env.SYPI_BUILD_PACKAGE_METADATA = metadata;
  }
  vi.resetModules();
  return import("../src/config.ts");
}

describe("embedded package metadata", () => {
  test("skips a binary sidecar manifest when finding the package root", async () => {
    const { findPackageDir } = await loadConfigWithBuildMetadata(undefined);
    const presentPaths = new Set([
      "/package/package.json",
      "/package/src",
      "/package/dist",
      "/package/dist/package.json",
    ]);

    expect(findPackageDir("/package/dist", (path) => presentPaths.has(path))).toBe("/package");
  });

  test("reads package metadata during normal development", async () => {
    const config = await loadConfigWithBuildMetadata(undefined);

    expect(config.PACKAGE_NAME).toBe("@synthryn/sypi-coding-agent");
    expect(config.VERSION).toBe("0.5.0");
  });

  test("uses valid compiler-injected metadata", async () => {
    const config = await loadConfigWithBuildMetadata(
      JSON.stringify({
        name: "@example/compiled-agent",
        version: "1.2.3",
        sypi: { stateDir: ".sypi" },
      }),
    );

    expect(config.PACKAGE_NAME).toBe("@example/compiled-agent");
    expect(config.VERSION).toBe("1.2.3");
    expect(config.APP_NAME).toBe("sypi");
    expect(config.CONFIG_DIR_NAME).toBe(".sypi");
    expect(config.ENV_AGENT_DIR).toBe("SYPI_CODING_AGENT_DIR");
  });

  test.each([
    "{",
    "null",
    "[]",
    JSON.stringify({ name: 42 }),
    JSON.stringify({ name: "missing-version", sypi: { stateDir: ".sypi" } }),
    JSON.stringify({ version: "1.0.0", sypi: { stateDir: ".sypi" } }),
    JSON.stringify({ name: "wrong-state", version: "1.0.0", sypi: { stateDir: "state" } }),
    ...(["pi", "piConfig", "sypiConfig"] as const).map((legacyNamespace) =>
      JSON.stringify({
        name: "legacy-shadow",
        version: "1.0.0",
        sypi: { stateDir: ".sypi" },
        [legacyNamespace]: {},
      }),
    ),
  ])("refuses invalid compiler metadata: %s", async (metadata) => {
    await expect(loadConfigWithBuildMetadata(metadata)).rejects.toThrow(
      "invalid product package manifest",
    );
  });
});
