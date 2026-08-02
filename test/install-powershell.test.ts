import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const INSTALLER = join(dirname(fileURLToPath(import.meta.url)), "..", "install.ps1");
const ASSET = "sypi-win32-x64.exe";
// Node reports `vN`; the extra tag prefix proves the installer strips exactly one leading `v`.
const GOOD_VERSION = `v${process.version}`;
const RELEASE_SMOKE = process.env["SYPI_RELEASE_SMOKE"] === "1";
const PACKAGE_VERSION = (
  JSON.parse(
    readFileSync(join(dirname(INSTALLER), "packages", "coding-agent", "package.json"), "utf8"),
  ) as { version: string }
).version;
const RELEASE_BINARY =
  process.env["SYPI_RELEASE_BINARY"] ??
  join(dirname(INSTALLER), "packages", "coding-agent", "dist", ASSET);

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
      env: {
        ...process.env,
        PROCESSOR_ARCHITECTURE: architecture,
        TEMP: installDir,
        TMP: installDir,
      },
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
  it.runIf(RELEASE_SMOKE)("installs and executes the exact Windows release asset", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-release-"));
    const version = `v${PACKAGE_VERSION}`;
    const binary = readFileSync(RELEASE_BINARY);
    const release = await startRelease(binary);
    try {
      const run = await install(release.url, clean, version);
      expect(run.status).toBe(0);
      const installed = join(clean, "sypi.exe");
      expect(createHash("sha256").update(readFileSync(installed)).digest("hex")).toBe(
        createHash("sha256").update(binary).digest("hex"),
      );
      const probe = spawnSync(installed, ["--version"], { encoding: "utf8", timeout: 60_000 });
      expect(probe.status).toBe(0);
      expect(probe.stdout.trim()).toBe(PACKAGE_VERSION);
      expect(readdirSync(clean)).toEqual(["sypi.exe"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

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

  it("installs beside existing pi and jardopi launchers", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-coexist-"));
    const pi = join(clean, "pi.exe");
    const jardopi = join(clean, "jardopi.exe");
    copyFileSync(process.execPath, pi);
    copyFileSync(process.execPath, jardopi);
    const piHash = createHash("sha256").update(readFileSync(pi)).digest("hex");
    const jardopiHash = createHash("sha256").update(readFileSync(jardopi)).digest("hex");
    const release = await startRelease(GOOD_BINARY);
    try {
      const run = await install(release.url, clean, GOOD_VERSION);
      expect(run.status).toBe(0);
      expect(createHash("sha256").update(readFileSync(pi)).digest("hex")).toBe(piHash);
      expect(createHash("sha256").update(readFileSync(jardopi)).digest("hex")).toBe(jardopiHash);
      expect(readdirSync(clean).toSorted()).toEqual(["jardopi.exe", "pi.exe", "sypi.exe"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("refuses a directory at the binary destination without staging a binary", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-directory-"));
    const destination = join(clean, "sypi.exe");
    const marker = join(destination, "keep");
    mkdirSync(destination);
    writeFileSync(marker, "unchanged");
    const release = await startRelease(GOOD_BINARY);
    try {
      const run = await install(release.url, clean, GOOD_VERSION);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("is a directory");
      expect(readFileSync(marker, "utf8")).toBe("unchanged");
      expect(readdirSync(clean)).toEqual(["sypi.exe"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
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
