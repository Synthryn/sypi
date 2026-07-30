import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const INSTALLER = join(dirname(fileURLToPath(import.meta.url)), "..", "install.ps1");
const ASSET = "sypi-win32-x64.exe";
// Node reports `vN`; the extra tag prefix proves the installer strips exactly one leading `v`.
const GOOD_VERSION = `v${process.version}`;

function availablePowerShell(): string | undefined {
  if (process.platform !== "win32") return undefined;
  for (const command of ["pwsh.exe", "powershell.exe"]) {
    const probe = spawnSync(command, ["-NoProfile", "-NonInteractive", "-Command", "$null"], {
      stdio: "ignore",
    });
    if (probe.status === 0) return command;
  }
  return undefined;
}

const POWERSHELL = availablePowerShell();
const GOOD_BINARY = POWERSHELL === undefined ? Buffer.alloc(0) : readFileSync(process.execPath);

interface Release {
  readonly url: string;
  close(): Promise<void>;
}

function startRelease(binary: Buffer): Promise<Release> {
  const digest = createHash("sha256").update(binary).digest("hex");
  const server: Server = createServer((req, res) => {
    if (req.url?.endsWith(`/${ASSET}`) === true) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(binary);
      return;
    }
    if (req.url?.endsWith("/checksums.txt") === true) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${digest}  ${ASSET}\n`);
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

function install(
  base: string,
  installDir: string,
  version: string,
  architecture = "AMD64",
): Promise<Run> {
  if (POWERSHELL === undefined) throw new Error("PowerShell is unavailable");
  const child = spawn(
    POWERSHELL,
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      INSTALLER,
      "-Version",
      version,
      "-InstallDir",
      installDir,
      "-ReleaseBase",
      base,
    ],
    {
      env: { ...process.env, PROCESSOR_ARCHITECTURE: architecture },
    },
  );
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
  installDir = mkdtempSync(join(tmpdir(), "sypi-install-powershell-"));
});

afterAll(() => {
  rmSync(installDir, { recursive: true, force: true });
});

describe.skipIf(POWERSHELL === undefined)("install.ps1", () => {
  it("uses the x64 release when PowerShell is 32-bit on a 64-bit OS", async () => {
    const release = await startRelease(GOOD_BINARY);
    try {
      const run = await install(release.url, installDir, GOOD_VERSION, "x86");
      expect(run.status).toBe(0);
      const installed = join(installDir, "sypi.exe");
      expect(existsSync(installed)).toBe(true);
      expect(createHash("sha256").update(readFileSync(installed)).digest("hex")).toBe(
        createHash("sha256").update(GOOD_BINARY).digest("hex"),
      );
      expect(spawnSync(installed, ["--version"], { encoding: "utf8" }).stdout.trim()).toBe(
        process.version,
      );
      expect(readdirSync(installDir)).toEqual(["sypi.exe"]);
    } finally {
      await release.close();
    }
  });

  it("leaves the previous install untouched when the staged binary cannot run", async () => {
    const installed = join(installDir, "sypi.exe");
    copyFileSync(process.execPath, installed);
    const before = createHash("sha256").update(readFileSync(installed)).digest("hex");
    const release = await startRelease(Buffer.from("not an executable"));
    try {
      const run = await install(release.url, installDir, "v9.9.9");
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("downloaded binary did not run");
      expect(createHash("sha256").update(readFileSync(installed)).digest("hex")).toBe(before);
      expect(readdirSync(installDir)).toEqual(["sypi.exe"]);
    } finally {
      await release.close();
    }
  });

  it("leaves the previous install untouched when the staged version differs from the tag", async () => {
    const installed = join(installDir, "sypi.exe");
    copyFileSync(process.execPath, installed);
    const before = createHash("sha256").update(readFileSync(installed)).digest("hex");
    const release = await startRelease(GOOD_BINARY);
    try {
      const run = await install(release.url, installDir, "v0.0.0");
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain(`binary reports ${process.version}`);
      expect(createHash("sha256").update(readFileSync(installed)).digest("hex")).toBe(before);
      expect(readdirSync(installDir)).toEqual(["sypi.exe"]);
    } finally {
      await release.close();
    }
  });
});
