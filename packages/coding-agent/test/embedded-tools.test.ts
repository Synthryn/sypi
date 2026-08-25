import type * as NodeOs from "node:os";
import type * as NodeFs from "node:fs";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as EmbeddedToolsModule from "../src/utils/embedded-tools.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface FakeBun {
  readonly embeddedFiles: readonly FakeBlob[];
}

const hoisted = vi.hoisted(() => ({
  platformOverride: undefined as string | undefined,
  renameSyncOverride: undefined as ((from: string, to: string) => void) | undefined,
  chmodSyncSpy: vi.fn<(path: string, mode: number) => void>(),
}));

vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof NodeOs>("node:os");
  return {
    ...actual,
    platform: () => hoisted.platformOverride ?? actual.platform(),
  };
});

vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof NodeFs>("node:fs");
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (hoisted.renameSyncOverride) return hoisted.renameSyncOverride(from, to);
      return actual.renameSync(from, to);
    },
    chmodSync: (path: string, mode: number) => {
      hoisted.chmodSyncSpy(path, mode);
      return actual.chmodSync(path, mode);
    },
  };
});

async function loadEmbeddedTools(): Promise<typeof EmbeddedToolsModule> {
  return import("../src/utils/embedded-tools.ts");
}

function toArrayBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function setBunGlobal(bun: FakeBun | undefined): void {
  (globalThis as { Bun?: FakeBun }).Bun = bun;
}

function setBunVersion(version: string | undefined): void {
  const versions: Record<string, string> = { node: process.versions.node };
  if (version !== undefined) versions.bun = version;
  Object.defineProperty(process, "versions", { value: versions, configurable: true });
}

const originalVersions = Object.getOwnPropertyDescriptor(process, "versions");
const tempDirs: string[] = [];

function freshDestinationDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "embedded-tools-test-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.resetModules();
  if (originalVersions) Object.defineProperty(process, "versions", originalVersions);
  delete (globalThis as { Bun?: FakeBun }).Bun;
  hoisted.platformOverride = undefined;
  hoisted.renameSyncOverride = undefined;
  hoisted.chmodSyncSpy.mockClear();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("embeddedAssetName", () => {
  it("names the asset after the binary plus the current platform and arch", async () => {
    const { embeddedAssetName } = await loadEmbeddedTools();
    expect(embeddedAssetName("fd")).toBe(`fd-${process.platform}-${process.arch}`);
  });
});

describe("extractEmbeddedTool", () => {
  it("returns undefined off Bun even when a global happens to be present", async () => {
    const { extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion(undefined);
    setBunGlobal({
      embeddedFiles: [{ name: "fd-x-y-z", arrayBuffer: () => Promise.resolve(toArrayBuffer("x")) }],
    });

    await expect(extractEmbeddedTool("fd", freshDestinationDir())).resolves.toBeUndefined();
  });

  it("returns undefined when Bun exposes no embeddedFiles array", async () => {
    const { extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion("1.2.0");
    setBunGlobal({} as unknown as FakeBun);

    await expect(extractEmbeddedTool("fd", freshDestinationDir())).resolves.toBeUndefined();
  });

  it("returns undefined when no embedded blob matches the binary's prefix", async () => {
    const { extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion("1.2.0");
    setBunGlobal({
      embeddedFiles: [
        { name: "unrelated-thing-abc123", arrayBuffer: () => Promise.resolve(toArrayBuffer("x")) },
      ],
    });

    await expect(extractEmbeddedTool("fd", freshDestinationDir())).resolves.toBeUndefined();
  });

  it("extracts the matching blob, marks it executable, and returns its path", async () => {
    const { embeddedAssetName, extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion("1.2.0");
    const binaryName = "embedded-tools-test-tool";
    setBunGlobal({
      embeddedFiles: [
        {
          name: `${embeddedAssetName(binaryName)}-deadbeef`,
          arrayBuffer: () => Promise.resolve(toArrayBuffer("hello binary")),
        },
      ],
    });
    const dir = freshDestinationDir();

    const result = await extractEmbeddedTool(binaryName, dir);

    expect(result).toBe(join(dir, binaryName));
    if (!result) {
      throw new Error("expected extracted tool path");
    }
    expect(readFileSync(result, "utf-8")).toBe("hello binary");
    if (process.platform === "win32") {
      return; // chmod behavior for win32 is covered by the sibling test
    }
    expect(statSync(result).mode & 0o777).toBe(0o755);
    expect(hoisted.chmodSyncSpy).toHaveBeenCalledWith(expect.stringContaining(".tmp"), 0o755);
  });

  it("appends .exe and skips chmod when extracting for win32", async () => {
    const { embeddedAssetName, extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion("1.2.0");
    hoisted.platformOverride = "win32";
    const binaryName = "embedded-tools-test-tool-win";
    setBunGlobal({
      embeddedFiles: [
        {
          name: `${embeddedAssetName(binaryName)}-deadbeef`,
          arrayBuffer: () => Promise.resolve(toArrayBuffer("hello win")),
        },
      ],
    });
    const dir = freshDestinationDir();

    const result = await extractEmbeddedTool(binaryName, dir);

    expect(result).toBe(join(dir, `${binaryName}.exe`));
    expect(hoisted.chmodSyncSpy).not.toHaveBeenCalled();
  });

  it("reuses an existing destination without re-extracting", async () => {
    const { embeddedAssetName, extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion("1.2.0");
    const binaryName = "embedded-tools-test-cached";
    const dir = freshDestinationDir();
    const destination = join(dir, binaryName);
    writeFileSync(destination, "already there");
    setBunGlobal({
      embeddedFiles: [
        {
          name: `${embeddedAssetName(binaryName)}-deadbeef`,
          arrayBuffer: () => Promise.resolve(toArrayBuffer("fresh copy")),
        },
      ],
    });

    const result = await extractEmbeddedTool(binaryName, dir);

    expect(result).toBe(destination);
    expect(readFileSync(destination, "utf-8")).toBe("already there");
    expect(hoisted.chmodSyncSpy).not.toHaveBeenCalled();
  });

  it("resolves to the concurrent winner's file when its own rename loses the race", async () => {
    const { embeddedAssetName, extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion("1.2.0");
    const binaryName = "embedded-tools-test-race";
    const dir = freshDestinationDir();
    const destination = join(dir, binaryName);
    hoisted.renameSyncOverride = (_from, to) => {
      writeFileSync(to, "winner content");
      throw new Error("EEXIST: simulated concurrent rename");
    };
    setBunGlobal({
      embeddedFiles: [
        {
          name: `${embeddedAssetName(binaryName)}-deadbeef`,
          arrayBuffer: () => Promise.resolve(toArrayBuffer("my content")),
        },
      ],
    });

    const result = await extractEmbeddedTool(binaryName, dir);

    expect(result).toBe(destination);
    expect(readFileSync(destination, "utf-8")).toBe("winner content");
    expect(existsSync(`${destination}.${process.pid}`)).toBe(false);
  });

  it("propagates the failure when no concurrent writer resolved the race", async () => {
    const { embeddedAssetName, extractEmbeddedTool } = await loadEmbeddedTools();
    setBunVersion("1.2.0");
    const binaryName = "embedded-tools-test-failure";
    const dir = freshDestinationDir();
    hoisted.renameSyncOverride = () => {
      throw new Error("EPERM: simulated unrecoverable failure");
    };
    setBunGlobal({
      embeddedFiles: [
        {
          name: `${embeddedAssetName(binaryName)}-deadbeef`,
          arrayBuffer: () => Promise.resolve(toArrayBuffer("x")),
        },
      ],
    });

    await expect(extractEmbeddedTool(binaryName, dir)).rejects.toThrow(
      "EPERM: simulated unrecoverable failure",
    );
    expect(existsSync(join(dir, binaryName))).toBe(false);
  });
});
