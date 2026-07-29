/**
 * CLI smoke test for install.sh, served by a local release server.
 *
 * The installer is the one artifact whose bugs land on a user's machine rather
 * than in the gate, so its two failure modes are exercised for real: a good
 * release installs a running binary, and a tampered one installs nothing.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const INSTALLER = join(dirname(fileURLToPath(import.meta.url)), "..", "install.sh");
const VERSION = "v9.9.9";

/** A stand-in release binary: the installer only requires that it runs. */
const FAKE_BINARY = "#!/bin/sh\necho 9.9.9\n";

const target = `${process.platform}-${process.arch}`;

interface Release {
  readonly url: string;
  close(): Promise<void>;
}

/** Serve one release, optionally with a checksum that does not match. */
function startRelease(options: { corrupt?: boolean } = {}): Promise<Release> {
  const digest = createHash("sha256").update(FAKE_BINARY).digest("hex");
  const recorded = options.corrupt === true ? "0".repeat(64) : digest;
  const server: Server = createServer((req, res) => {
    if (req.url === `/${VERSION}/sypi-${target}`) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(FAKE_BINARY);
      return;
    }
    if (req.url === `/${VERSION}/checksums.txt`) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${recorded}  sypi-${target}\n`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Async on purpose: the release server runs in this process, so a blocking
 * spawn would deadlock the request the installer makes against it.
 */
function install(base: string, installDir: string): Promise<Run> {
  const child = spawn("sh", [INSTALLER], {
    env: {
      ...process.env,
      SYPI_VERSION: VERSION,
      SYPI_INSTALL_DIR: installDir,
      SYPI_RELEASE_BASE: base,
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

let installDir: string;

beforeAll(() => {
  installDir = mkdtempSync(join(tmpdir(), "sypi-install-"));
});

afterAll(() => {
  rmSync(installDir, { recursive: true, force: true });
});

// Sh, curl and a POSIX shell: the installer's own preconditions.
describe.skipIf(process.platform === "win32")("install.sh", () => {
  it("installs a runnable binary under the product's name", async () => {
    const release = await startRelease();
    try {
      const run = await install(release.url, installDir);
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      const installed = join(installDir, "sypi");
      expect(existsSync(installed)).toBe(true);
      expect(readFileSync(installed, "utf8")).toBe(FAKE_BINARY);
      expect(spawnSync(installed, [], { encoding: "utf8" }).stdout.trim()).toBe("9.9.9");
      expect(run.stdout).toContain("installed sypi 9.9.9");
    } finally {
      await release.close();
    }
  });

  it("installs nothing when the checksum does not match", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-bad-"));
    const release = await startRelease({ corrupt: true });
    try {
      const run = await install(release.url, clean);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("failed its checksum");
      expect(existsSync(join(clean, "sypi"))).toBe(false);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("refuses a release whose asset is missing", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-404-"));
    const release = await startRelease();
    try {
      const run = await install(`${release.url}/absent`, clean);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("could not download");
      expect(existsSync(join(clean, "sypi"))).toBe(false);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("leaves the previous install in place when a later one fails", async () => {
    const good = await startRelease();
    try {
      expect((await install(good.url, installDir)).status).toBe(0);
    } finally {
      await good.close();
    }
    const stale = join(installDir, "sypi");
    writeFileSync(stale, "#!/bin/sh\necho 1.0.0\n");
    chmodSync(stale, 0o755);
    const bad = await startRelease({ corrupt: true });
    try {
      expect((await install(bad.url, installDir)).status).not.toBe(0);
    } finally {
      await bad.close();
    }
    expect(spawnSync(stale, [], { encoding: "utf8" }).stdout.trim()).toBe("1.0.0");
  });
});
