import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BinaryApprovalError,
  BinaryMissingError,
  REGISTRY_URL,
  disclose,
  install,
  launchOf,
  platformKey,
  remove,
  status,
  type BinaryDeps,
} from "../../../../../packages/runtime/src/providers/antigravity/binary.ts";

const ARCHIVE_URL = "https://dl.google.com/agy-extensions/releases/macos/agy-acp-server-1.5.2.zip";
const BYTES = Buffer.from("not really a zip");
const SHA = createHash("sha256").update(BYTES).digest("hex");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const directory = (): string => {
  const root = mkdtempSync(join(tmpdir(), "sypi-agent-binary-"));
  roots.push(root);
  return join(root, "antigravity");
};

function setup(
  options: { sha?: string; archive?: string; served?: Buffer; version?: string } = {},
) {
  const calls: string[] = [];
  const registry = {
    agents: [
      {
        id: "antigravity-acp",
        version: options.version ?? "1.5.2",
        license_url: "https://antigravity.google/terms",
        distribution: {
          binary: {
            "darwin-aarch64": {
              archive: options.archive ?? ARCHIVE_URL,
              cmd: "./agy_acp_server.par",
              sha256: options.sha ?? SHA,
            },
          },
        },
      },
    ],
  };
  const fetcher: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url === REGISTRY_URL) return Promise.resolve(Response.json(registry));
    if (init?.method === "HEAD")
      return Promise.resolve(
        new Response(null, { headers: { "content-length": String(BYTES.length) } }),
      );
    return Promise.resolve(new Response(options.served ?? BYTES));
  };
  const deps: BinaryDeps = {
    fetcher,
    platform: "darwin",
    arch: "arm64",
    extract: (_archive, into) => {
      writeFileSync(join(into, "agy_acp_server.par"), "#!/bin/sh\n");
      return Promise.resolve();
    },
  };
  return { deps, calls };
}

const approved = { version: "1.5.2", sha256: SHA };

describe("a missing binary", () => {
  it("is reported as missing, and launching it names the install to approve", async () => {
    const dir = directory();
    expect(await status(dir)).toEqual({ state: "missing" });
    await expect(launchOf(dir)).rejects.toThrow(BinaryMissingError);
    await expect(launchOf(dir)).rejects.toThrow(/not installed.*Approve its install/u);
  });

  it("says plainly when Google publishes nothing for this platform", async () => {
    const { deps } = setup();
    await expect(disclose(directory(), { ...deps, arch: "riscv64" })).rejects.toThrow(
      "no Antigravity agent for darwin-riscv64",
    );
  });
});

describe("what a person is shown before anything is downloaded", () => {
  it("names the source, version, size, checksum, location and what it runs, without downloading", async () => {
    const dir = directory();
    const { deps, calls } = setup();
    const shown = await disclose(dir, deps);
    expect(shown).toMatchObject({
      version: "1.5.2",
      platform: "darwin-aarch64",
      sourceUrl: ARCHIVE_URL,
      sizeBytes: BYTES.length,
      sha256: SHA,
      runs: "./agy_acp_server.par",
    });
    expect(shown.location).toBe(join(dir, "1.5.2"));
    expect(shown.executes).toContain("edits files and runs commands itself");
    expect(calls).toEqual([`GET ${REGISTRY_URL}`, `HEAD ${ARCHIVE_URL}`]);
  });
});

describe("installing", () => {
  it("downloads nothing without the person's approval", async () => {
    const dir = directory();
    const { deps, calls } = setup();
    const refused = await install(dir, undefined, deps).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(BinaryApprovalError);
    expect((refused as BinaryApprovalError).disclosure.sha256).toBe(SHA);
    expect(calls.filter((call) => call === `GET ${ARCHIVE_URL}`)).toEqual([]);
    expect(await status(dir)).toEqual({ state: "missing" });
  });

  it("refuses an approval of a release that is no longer the published one", async () => {
    const dir = directory();
    const { deps, calls } = setup();
    await expect(install(dir, { version: "1.5.2", sha256: "0".repeat(64) }, deps)).rejects.toThrow(
      /changed since you were shown it/u,
    );
    expect(calls.filter((call) => call === `GET ${ARCHIVE_URL}`)).toEqual([]);
  });

  it("installs the approved release, verified, executable, and launchable", async () => {
    const dir = directory();
    const { deps, calls } = setup();
    const result = await install(dir, approved, deps);
    expect(result).toEqual({
      state: "installed",
      version: "1.5.2",
      path: join(dir, "1.5.2", "agy_acp_server.par"),
    });
    expect(calls.filter((call) => call === `GET ${ARCHIVE_URL}`)).toHaveLength(1);
    expect(statSync(join(dir, "1.5.2", "agy_acp_server.par")).mode & 0o111).not.toBe(0);
    expect(await launchOf(dir)).toEqual({
      command: join(dir, "1.5.2", "agy_acp_server.par"),
      args: [],
    });
    expect(readdirSync(dir).toSorted()).toEqual(["1.5.2", "install.json"]);
  });

  it("installs nothing when the download does not match the published checksum", async () => {
    const dir = directory();
    const { deps } = setup({ served: Buffer.from("tampered") });
    await expect(install(dir, approved, deps)).rejects.toThrow(
      /does not match its published SHA-256/u,
    );
    expect(await status(dir)).toEqual({ state: "missing" });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses an archive that is not on Google's download host", async () => {
    const { deps } = setup({ archive: "https://example.com/agent.zip" });
    await expect(disclose(directory(), deps)).rejects.toThrow(/not usable/u);
  });

  it("removes the install on request", async () => {
    const dir = directory();
    const { deps } = setup();
    await install(dir, approved, deps);
    await remove(dir);
    expect(await status(dir)).toEqual({ state: "missing" });
  });

  it("refuses a registry version that is `.`, `..` or climbs out, and deletes nothing", async () => {
    for (const version of [".", "..", "../x", "1..2", ".hidden"]) {
      const dir = directory();
      mkdirSync(dir, { recursive: true });
      const sentinel = join(dir, "sentinel.txt");
      writeFileSync(sentinel, "kept");
      const { deps } = setup({ version });
      await expect(disclose(dir, deps)).rejects.toThrow(/not usable/u);
      await expect(install(dir, { version, sha256: SHA }, deps)).rejects.toThrow(/not usable/u);
      expect(statSync(sentinel).isFile()).toBe(true);
    }
  });
});

describe("platformKey", () => {
  it("uses the registry's names for the machine", () => {
    expect(platformKey("darwin", "arm64")).toBe("darwin-aarch64");
    expect(platformKey("linux", "x64")).toBe("linux-x86_64");
    expect(platformKey("win32", "arm64")).toBe("windows-aarch64");
  });
});
