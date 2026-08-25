/**
 * CLI smoke test for install.sh, served by a local release server.
 *
 * The installer is the one artifact whose bugs land on a user's machine rather
 * than in the gate, so releases are served and installed for real here.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  chmodSync,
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
import { TerminalSession } from "./bench/harness/driver.ts";
import { mockModels } from "./bench/harness/fixtures.ts";
import { startMockModel, type MockModel } from "./bench/harness/mock-model.ts";

const INSTALLER = join(dirname(fileURLToPath(import.meta.url)), "..", "install.sh");
const VERSION = "v9.9.9";
const RELEASE_SMOKE = process.env["SYPI_RELEASE_SMOKE"] === "1";
const PACKAGE_VERSION = (
  JSON.parse(
    readFileSync(join(dirname(INSTALLER), "packages", "coding-agent", "package.json"), "utf8"),
  ) as {
    version: string;
  }
).version;
const HOST_RELEASE_BINARY =
  process.env["SYPI_RELEASE_BINARY"] ??
  join(
    dirname(INSTALLER),
    "packages",
    "coding-agent",
    "dist",
    `sypi-${process.platform}-${process.arch}`,
  );

/** A stand-in release binary with the expected version contract. */
const FAKE_BINARY = "#!/bin/sh\necho 9.9.9\n";
const STAGE_AWARE_BINARY =
  '#!/bin/sh\ncase "$0" in\n"$SYPI_INSTALL_DIR"/.sypi.*) echo 9.9.9 ;;\n*) echo 0.0.0 ;;\nesac\n';

const target = `${process.platform}-${process.arch}`;

interface Release {
  readonly url: string;
  close(): Promise<void>;
}

/** Serve one release, optionally with a checksum that does not match. */
function startRelease(
  options: { binary?: string | Buffer; corrupt?: boolean; delayMs?: number; version?: string } = {},
): Promise<Release> {
  const binary = options.binary ?? FAKE_BINARY;
  const version = options.version ?? VERSION;
  const digest = createHash("sha256").update(binary).digest("hex");
  const recorded = options.corrupt === true ? "0".repeat(64) : digest;
  const server: Server = createServer((req, res) => {
    const respond = (): void => {
      if (req.url === `/${version}/sypi-${target}`) {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(binary);
        return;
      }
      if (req.url === `/${version}/checksums.txt`) {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`${recorded}  sypi-${target}\n`);
        return;
      }
      res.writeHead(404);
      res.end();
    };
    if (options.delayMs === undefined) respond();
    else setTimeout(respond, options.delayMs);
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
function install(base: string, installDir: string, version = VERSION): Promise<Run> {
  const child = spawn("sh", [INSTALLER], {
    env: {
      ...process.env,
      SYPI_VERSION: version,
      SYPI_INSTALL_DIR: installDir,
      SYPI_RELEASE_BASE: base,
      TMPDIR: installDir,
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

function terminalInstall(base: string, installDir: string): Promise<TerminalSession> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  env["SYPI_VERSION"] = VERSION;
  env["SYPI_INSTALL_DIR"] = installDir;
  env["SYPI_RELEASE_BASE"] = base;
  env["TMPDIR"] = installDir;
  env["TERM"] = "xterm-256color";
  delete env["COLORTERM"];
  delete env["NO_COLOR"];
  delete env["SYPI_NO_ANIMATION"];
  return TerminalSession.start({
    command: "/bin/sh",
    args: [INSTALLER],
    cwd: dirname(INSTALLER),
    env,
    cols: 60,
    rows: 40,
    terminalName: "xterm",
  });
}

function firstRunSession(
  binary: string,
  projectDir: string,
  home: string,
): Promise<TerminalSession> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  env["HOME"] = home;
  delete env["SYPI_CODING_AGENT_DIR"];
  env["SYPI_EXPERIMENTAL"] = "1";
  env["SYPI_OFFLINE"] = "1";
  env["TERM"] = "xterm-256color";
  return TerminalSession.start({
    command: "/bin/sh",
    args: ["-c", 'exec "$@"', "sypi", binary, "--model", "mock/mock-model", "--no-session"],
    cwd: projectDir,
    env,
    spawnTimeoutMs: 25_000,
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
  it.runIf(RELEASE_SMOKE)("installs, completes onboarding, and starts a session", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-onboarding-"));
    const home = mkdtempSync(join(tmpdir(), "sypi-install-home-"));
    const projectDir = mkdtempSync(join(tmpdir(), "sypi-install-project-"));
    const agentDir = join(home, ".sypi");
    let mock: MockModel | undefined;
    let terminal: TerminalSession | undefined;
    const version = `v${PACKAGE_VERSION}`;
    const release = await startRelease({ binary: readFileSync(HOST_RELEASE_BINARY), version });
    try {
      mock = await startMockModel(() => ({ text: "onboarding-ok", stopReason: "end_turn" }));
      mkdirSync(agentDir);
      writeFileSync(join(agentDir, "models.json"), `${JSON.stringify(mockModels(mock.url))}\n`);

      expect((await install(release.url, clean, version)).status).toBe(0);
      terminal = await firstRunSession(join(clean, "sypi"), projectDir, home);
      await terminal.waitForText("Welcome to sypi", { timeoutMs: 25_000 });
      terminal.press("enter");
      await terminal.waitForText("Opt-in to anonymous usage data sharing?", { timeoutMs: 25_000 });
      terminal.press("enter");
      await terminal.waitForText("mock-model", { timeoutMs: 25_000 });
      terminal.run("say something");
      await terminal.waitForText("onboarding-ok", { timeoutMs: 25_000 });

      const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as {
        firstRun?: unknown;
        enableAnalytics?: unknown;
      };
      expect(settings.firstRun).toBeDefined();
      expect(settings.enableAnalytics).toBe(false);
    } finally {
      await terminal?.dispose();
      await mock?.close();
      await release.close();
      rmSync(home, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it.runIf(RELEASE_SMOKE)("installs the exact host release artifact", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-release-"));
    const version = `v${PACKAGE_VERSION}`;
    const binary = readFileSync(HOST_RELEASE_BINARY);
    const release = await startRelease({ binary, version });
    try {
      const run = await install(release.url, clean, version);
      expect(run.status).toBe(0);
      const installed = join(clean, "sypi");
      expect(createHash("sha256").update(readFileSync(installed)).digest("hex")).toBe(
        createHash("sha256").update(binary).digest("hex"),
      );
      expect(spawnSync(installed, ["--version"], { encoding: "utf8" }).stdout.trim()).toBe(
        PACKAGE_VERSION,
      );
      expect(readdirSync(clean)).toEqual(["sypi"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("requires an explicit version for a custom release base", async () => {
    const run = await install("http://127.0.0.1:1", installDir, "");

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("SYPI_VERSION is required when SYPI_RELEASE_BASE is set");
  });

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
      expect(run.stdout).not.toContain("\u001B");
    } finally {
      await release.close();
    }
  });

  it("renders branded progress in place for terminal installs", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-terminal-"));
    const release = await startRelease({ delayMs: 350 });
    let terminal: TerminalSession | undefined;
    try {
      terminal = await terminalInstall(release.url, clean);
      await terminal.waitForText("installed sypi 9.9.9");
      expect(await terminal.exited).toBe(0);
      expect(terminal.screen()).toContain("SyPi installer");
      expect(
        terminal
          .screen()
          .split("\n")
          .filter((line) => /[█▄▀]/u.test(line)),
      ).toHaveLength(16);
      for (const color of ["35", "91", "34", "95"]) {
        expect(terminal.bytes()).toContain(`\u001B[${color}m`);
      }
      expect(terminal.screen()).not.toMatch(/\[(?:-|\\|\||\/)\] install: downloading/u);
      expect(terminal.bytes().match(/install: downloading sypi/g)?.length).toBeGreaterThan(1);
    } finally {
      await terminal?.dispose();
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("installs beside existing pi and jardopi launchers", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-coexist-"));
    const pi = join(clean, "pi");
    const jardopi = join(clean, "jardopi");
    writeFileSync(pi, "#!/bin/sh\necho pi\n");
    writeFileSync(jardopi, "#!/bin/sh\necho jardopi\n");
    chmodSync(pi, 0o755);
    chmodSync(jardopi, 0o755);
    const release = await startRelease();
    try {
      const run = await install(release.url, clean);
      expect(run.status).toBe(0);
      expect(readFileSync(pi, "utf8")).toBe("#!/bin/sh\necho pi\n");
      expect(readFileSync(jardopi, "utf8")).toBe("#!/bin/sh\necho jardopi\n");
      expect(readdirSync(clean).toSorted()).toEqual(["jardopi", "pi", "sypi"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("probes the candidate on the destination filesystem before the final rename", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-atomic-"));
    const release = await startRelease({ binary: STAGE_AWARE_BINARY });
    try {
      const run = await install(release.url, clean);
      expect(run.status).toBe(0);
      const installed = join(clean, "sypi");
      expect(readFileSync(installed, "utf8")).toBe(STAGE_AWARE_BINARY);
      expect(spawnSync(installed, [], { encoding: "utf8" }).stdout.trim()).toBe("0.0.0");
      expect(readdirSync(clean)).toEqual(["sypi"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("refuses a directory at the binary destination without staging a binary", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-directory-"));
    const destination = join(clean, "sypi");
    const marker = join(destination, "keep");
    mkdirSync(destination);
    writeFileSync(marker, "unchanged");
    const release = await startRelease();
    try {
      const run = await install(release.url, clean);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("is a directory");
      expect(readFileSync(marker, "utf8")).toBe("unchanged");
      expect(readdirSync(clean)).toEqual(["sypi"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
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

  it("checks the staged binary before replacing the previous install", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-stage-"));
    const installed = join(clean, "sypi");
    writeFileSync(installed, "#!/bin/sh\necho 1.0.0\n");
    chmodSync(installed, 0o755);
    const release = await startRelease({ binary: "#!/bin/sh\nexit 1\n" });
    try {
      const run = await install(release.url, clean);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("downloaded binary did not run");
      expect(readFileSync(installed, "utf8")).toBe("#!/bin/sh\necho 1.0.0\n");
      expect(spawnSync(installed, [], { encoding: "utf8" }).stdout.trim()).toBe("1.0.0");
      expect(readdirSync(clean)).toEqual(["sypi"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("rejects a candidate that reports the wrong version", async () => {
    const clean = mkdtempSync(join(tmpdir(), "sypi-install-version-"));
    const installed = join(clean, "sypi");
    writeFileSync(installed, "#!/bin/sh\necho 1.0.0\n");
    chmodSync(installed, 0o755);
    const release = await startRelease({ binary: "#!/bin/sh\necho 9.9.8\n" });
    try {
      const run = await install(release.url, clean);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("release is v9.9.9 but the binary reports 9.9.8");
      expect(readFileSync(installed, "utf8")).toBe("#!/bin/sh\necho 1.0.0\n");
      expect(readdirSync(clean)).toEqual(["sypi"]);
    } finally {
      await release.close();
      rmSync(clean, { recursive: true, force: true });
    }
  });
});
