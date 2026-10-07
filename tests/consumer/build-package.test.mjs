import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const RUNTIME_PACKAGES = [
  "@sytui/controllers",
  "@sytui/core",
  "@sytui/extension-host",
  "@sytui/extension-sdk",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/spec",
  "@sytui/ui",
  "eventsource-parser",
  "sytui",
  "yaml",
];
const TERMINAL_CONTROL = new RegExp(
  String.raw`\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[()][0-2A-Z])`,
  "gu",
);

function terminalText(output) {
  return output.replace(TERMINAL_CONTROL, "").replaceAll("\r", "\n");
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

test("private pack imports the client and admits a profile from its runtime closure", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const scratch = mkdtempSync(join(tmpdir(), "sypi-packed-package-"));
  const packageRoot = join(scratch, "package");
  let journal;
  try {
    execFileSync("tar", ["-xzf", packedArchive, "-C", scratch], {
      stdio: "pipe",
      timeout: 10_000,
    });
    assert.ok(existsSync(join(packageRoot, "dist/apps/tui/src/app/client-app.js")));
    assert.ok(existsSync(join(packageRoot, "dist/packages/client/src/session.js")));

    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    assert.deepEqual(
      [...manifest.bundleDependencies].toSorted((left, right) => left.localeCompare(right)),
      [...RUNTIME_PACKAGES].toSorted((left, right) => left.localeCompare(right)),
    );
    for (const name of RUNTIME_PACKAGES) {
      const dependency = join(packageRoot, "node_modules", ...name.split("/"));
      assert.ok(existsSync(join(dependency, "package.json")), `missing bundled dependency ${name}`);
      if (name.startsWith("@sytui/")) {
        assert.ok(existsSync(join(dependency, "LICENSE")), `missing ${name} license`);
        assert.ok(existsSync(join(dependency, "THIRD-PARTY-NOTICES")), `missing ${name} notices`);
      }
    }
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/testing")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/primitives")), false);

    const client = await import(
      pathToFileURL(join(packageRoot, "dist/apps/tui/src/app/client-app.js")).href
    );
    assert.equal(typeof client.createClientWorkspace, "function");

    const { ProfileDraftCatalog } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/profiles/drafts.js")).href
    );
    const { RuntimeSubmissionAdmission } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/sessions/admission.js")).href
    );
    const { openJournal } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/storage/journal.js")).href
    );
    const profileId = "profile-a";
    const profiles = new ProfileDraftCatalog({
      profiles: new Map([
        [
          profileId,
          {
            status: "available",
            definition: {
              id: profileId,
              displayName: "Profile A",
              revision: "saved:1",
              sections: { appearance: { local: { theme: "day" } } },
            },
          },
        ],
      ]),
      schemas: {
        authReferences: { kind: "object", fields: {} },
        appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
        permissionRequests: { kind: "object", fields: {} },
        pluginConfiguration: { kind: "namespaces" },
      },
      builtin: {
        revision: "builtin:1",
        sections: {
          authReferences: {},
          appearance: { theme: "default" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    const scope = {
      identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
      clientId: "client-1",
      submissionId: "request-1",
    };
    journal = await openJournal(join(scratch, "journal.sqlite"));
    assert.equal(journal.build.sqliteVersion, "3.51.3");
    const result = await new RuntimeSubmissionAdmission({ profiles, journal }).admit({
      scope,
      profileId,
      message: { text: "packed core" },
    });
    assert.equal(result.status, "admitted");
    assert.equal(result.admission.profile.profile.sections.appearance.values.theme, "day");
    assert.equal(result.admission.sequence, "1");
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
});

test("private package discovers declared skill metadata with its runtime YAML closure", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const scratch = mkdtempSync(join(tmpdir(), "sypi-packed-skill-metadata-"));
  const packageRoot = join(scratch, "package");
  try {
    execFileSync("tar", ["-xzf", packedArchive, "-C", scratch], {
      stdio: "pipe",
      timeout: 10_000,
    });

    const packageManifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    assert.ok(packageManifest.bundleDependencies.includes("yaml"));
    assert.equal(packageManifest.dependencies.yaml, "2.9.0");

    const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
    assert.equal(lock.packages[""].dependencies.yaml, "2.9.0");
    assert.equal(lock.packages["node_modules/yaml"].version, "2.9.0");
    assert.equal(lock.packages["node_modules/yaml"].license, "ISC");
    assert.equal(lock.packages["node_modules/yaml"].dev, undefined);
    assert.equal(lock.packages["node_modules/yaml"].optional, undefined);

    const yamlPackage = join(packageRoot, "node_modules/yaml");
    assert.ok(existsSync(join(yamlPackage, "LICENSE")));
    const yamlManifest = JSON.parse(readFileSync(join(yamlPackage, "package.json"), "utf8"));
    assert.equal(yamlManifest.version, "2.9.0");
    assert.equal(yamlManifest.license, "ISC");

    const root = join(scratch, "skills");
    const skillDirectory = join(root, "reader");
    mkdirSync(skillDirectory, { recursive: true });
    writeFileSync(
      join(skillDirectory, "SKILL.md"),
      "---\nname: reader\ndescription: Packed metadata\nmetadata:\n  source: packed\n---\nbody\n",
    );

    const { discoverSkillMetadata } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/skills/discovery.js")).href
    );
    const result = await discoverSkillMetadata({
      declaredRoots: [root],
      effectiveEnabledSkillIds: ["reader"],
    });
    assert.deepEqual(result.skills, [
      {
        metadata: {
          name: "reader",
          description: "Packed metadata",
          metadata: { source: "packed" },
        },
        source: {
          rootDirectory: realpathSync(root),
          skillDirectory: realpathSync(skillDirectory),
          skillFile: realpathSync(join(skillDirectory, "SKILL.md")),
        },
      },
    ]);
    assert.deepEqual(result.diagnostics, []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("one private package launches either selected SyTUI presentation", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const archiveFiles = execFileSync("tar", ["-tzf", packedArchive], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 5_000,
  })
    .trim()
    .split(/\r?\n/u);
  assert.ok(archiveFiles.includes("package/package.json"));
  assert.equal(
    archiveFiles.some((path) =>
      /(^|\/)(?:AGENTS\.md|CLAUDE\.md|PLAN\.md|LAWS\.md|TESTING\.md|\.codex|\.claude|\.solima)(?:\/|$)/u.test(
        path,
      ),
    ),
    false,
    "private instructions and local agent state must not be packaged",
  );
  assert.equal(
    archiveFiles.some((path) => path.startsWith("package/tests/")),
    false,
  );

  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "sypi-installed-commands-")));
  const prefix = join(scratch, "prefix");
  const workspaceDirectory = join(scratch, "workspace");
  const stateDirectory = join(scratch, "state");
  const preservedWorkspaceFile = join(workspaceDirectory, "keep.txt");
  const binDirectory = join(prefix, "node_modules", ".bin");
  const packageRoot = join(prefix, "node_modules", "sypi");
  const packageManifestPath = join(packageRoot, "package.json");
  const basePath = process.env["PATH"] ?? "";
  const installEnvironment = {
    PATH: [dirname(process.execPath), binDirectory, basePath].filter(Boolean).join(delimiter),
    HOME: scratch,
    TMPDIR: scratch,
  };

  let runtimeProcess;
  let runtimeExit;
  let runtimeExitPromise;
  let lineReader;
  let runtimeError;
  let stderr = "";
  let forcedTermination = false;
  let cleanupIncomplete = false;
  const stdoutLines = [];
  const outputWaiters = new Set();

  function waitForLine(predicate, label, timeoutMs) {
    const existing = stdoutLines.find(predicate);
    if (existing !== undefined) return Promise.resolve(existing);
    if (runtimeError) return Promise.reject(runtimeError);
    if (runtimeExit) return Promise.reject(new Error(`runtime exited before ${label}: ${stderr}`));

    return new Promise((resolveLine, rejectLine) => {
      const waiter = {
        predicate,
        resolve(line) {
          clearTimeout(timer);
          outputWaiters.delete(waiter);
          resolveLine(line);
        },
        reject(error) {
          clearTimeout(timer);
          outputWaiters.delete(waiter);
          rejectLine(error);
        },
      };
      const timer = setTimeout(
        () => waiter.reject(new Error(`runtime did not print ${label}: ${stderr}`)),
        timeoutMs,
      );
      outputWaiters.add(waiter);
    });
  }

  async function waitForRuntimeExit(timeoutMs) {
    if (runtimeExit) return Promise.resolve(runtimeExit);
    let timer;
    try {
      return await Promise.race([
        runtimeExitPromise,
        new Promise((_, rejectExit) => {
          timer = setTimeout(
            () => rejectExit(new Error(`runtime did not exit before the deadline: ${stderr}`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    mkdirSync(prefix, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    writeFileSync(preservedWorkspaceFile, "preserve this workspace file\n", { mode: 0o600 });
    execFileSync(
      "npm",
      [
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--cache",
        join(scratch, "npm-cache"),
        "--prefix",
        prefix,
        packedArchive,
      ],
      { cwd: scratch, env: installEnvironment, stdio: "pipe", timeout: 40_000 },
    );

    const packageManifest = JSON.parse(readFileSync(packageManifestPath, "utf8"));
    assert.equal(packageManifest.name, "sypi");
    assert.equal(packageManifest.private, true);
    assert.deepEqual(packageManifest.bin, {
      sypi: "./dist/apps/tui/src/main.js",
      "sypi-runtime": "./dist/packages/runtime/src/main.js",
    });
    assert.equal(lstatSync(packageRoot).isSymbolicLink(), false);
    assert.deepEqual(
      [...packageManifest.bundleDependencies].toSorted((left, right) => left.localeCompare(right)),
      [...RUNTIME_PACKAGES].toSorted((left, right) => left.localeCompare(right)),
    );
    for (const name of RUNTIME_PACKAGES) {
      const dependency = join(packageRoot, "node_modules", ...name.split("/"));
      assert.ok(existsSync(join(dependency, "package.json")), `missing bundled dependency ${name}`);
      if (name.startsWith("@sytui/")) {
        assert.ok(existsSync(join(dependency, "LICENSE")), `missing ${name} license`);
        assert.ok(existsSync(join(dependency, "THIRD-PARTY-NOTICES")), `missing ${name} notices`);
      }
    }
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/testing")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/primitives")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules/typescript")), false);

    const commandPaths = {
      sypi: join(packageRoot, "dist/apps/tui/src/main.js"),
      "sypi-runtime": join(packageRoot, "dist/packages/runtime/src/main.js"),
    };
    for (const [name, targetPath] of Object.entries(commandPaths)) {
      const commandPath = join(binDirectory, name);
      assert.equal(realpathSync(commandPath), realpathSync(targetPath));
      assert.equal(readFileSync(targetPath, "utf8").split(/\r?\n/u, 1)[0], "#!/usr/bin/env node");
      assert.notEqual(statSync(targetPath).mode & 0o111, 0, `${name} target must be executable`);
    }

    const invalidUi = spawnSync(
      join(binDirectory, "sypi"),
      [
        "--ui",
        "unsupported",
        "--state-directory",
        stateDirectory,
        "--workspace",
        workspaceDirectory,
      ],
      {
        cwd: workspaceDirectory,
        env: installEnvironment,
        encoding: "utf8",
        stdio: "pipe",
        timeout: 5_000,
      },
    );
    assert.equal(invalidUi.error, undefined, invalidUi.error?.message);
    assert.equal(invalidUi.signal, null);
    assert.equal(invalidUi.status, 1);
    assert.match(invalidUi.stderr, /--ui must be full or minimal/u);
    assert.equal(existsSync(stateDirectory), false);
    assert.equal(readFileSync(preservedWorkspaceFile, "utf8"), "preserve this workspace file\n");

    mkdirSync(stateDirectory, { mode: 0o700 });
    const physicalStateDirectory = realpathSync(stateDirectory);
    const physicalWorkspaceDirectory = realpathSync(workspaceDirectory);
    runtimeProcess = spawn(
      join(binDirectory, "sypi-runtime"),
      ["--state-directory", physicalStateDirectory, "--workspace", physicalWorkspaceDirectory],
      {
        cwd: physicalWorkspaceDirectory,
        env: installEnvironment,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    runtimeProcess.stderr.setEncoding("utf8");
    runtimeProcess.stderr.on("data", (chunk) => {
      if (stderr.length < 16_384) stderr += chunk.slice(0, 16_384 - stderr.length);
    });
    lineReader = createInterface({ input: runtimeProcess.stdout });
    lineReader.on("line", (line) => {
      stdoutLines.push(line);
      for (const waiter of outputWaiters) if (waiter.predicate(line)) waiter.resolve(line);
    });
    runtimeProcess.on("error", (error) => {
      runtimeError = error;
      for (const waiter of outputWaiters) waiter.reject(error);
    });
    runtimeExitPromise = new Promise((resolveExit) => {
      runtimeProcess.once("close", (code, signal) => {
        runtimeExit = { code, signal };
        for (const waiter of outputWaiters)
          waiter.reject(new Error(`runtime exited before readiness or shutdown: ${stderr}`));
        resolveExit(runtimeExit);
      });
    });

    const credentialLine = await waitForLine(
      (line) => line.startsWith("User credential: "),
      "the user credential path",
      15_000,
    );
    const socketLine = stdoutLines.find((line) => line.startsWith("Socket: "));
    assert.ok(stdoutLines.includes("SyPi private runtime ready"));
    assert.ok(socketLine);
    const socketPath = socketLine.slice("Socket: ".length);
    const credentialPath = credentialLine.slice("User credential: ".length);
    assert.equal(socketPath, join(physicalStateDirectory, "runtime.sock"));
    assert.equal(credentialPath, join(physicalStateDirectory, "runtime-user.token"));

    const ptySupervisor = String.raw`
import errno, fcntl, json, os, pty, selectors, signal, struct, subprocess, sys, termios

process_group = os.getpgrp()
session_id = os.getsid(0)
master, slave = pty.openpty()
fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 100, 0, 0))
rows, columns, _, _ = struct.unpack(
    "HHHH", fcntl.ioctl(master, termios.TIOCGWINSZ, struct.pack("HHHH", 0, 0, 0, 0))
)
pty_is_tty = os.isatty(slave)
environment = os.environ.copy()
environment.update({"TERM": "xterm-256color", "COLUMNS": "100", "LINES": "32"})
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave,
                         close_fds=True, env=environment)
os.close(slave)
info = {
    "processGroup": process_group,
    "parentProcessGroup": os.getpgid(os.getppid()),
    "sessionId": session_id,
    "parentSessionId": os.getsid(os.getppid()),
    "clientPid": child.pid,
    "clientGroup": os.getpgid(child.pid),
    "clientSession": os.getsid(child.pid),
    "rows": rows,
    "columns": columns,
    "stdinIsTty": pty_is_tty,
    "stdoutIsTty": pty_is_tty,
}
os.write(sys.stderr.fileno(), ("SYPI_PTY_START " + json.dumps(info) + "\n").encode())
os.set_blocking(master, False)
selector = selectors.DefaultSelector()
selector.register(master, selectors.EVENT_READ, "terminal")
selector.register(sys.stdin.fileno(), selectors.EVENT_READ, "control")
drained = False
while not drained:
    for key, _ in selector.select(0.1):
        if key.data == "control":
            control = os.read(sys.stdin.fileno(), 4096)
            if not control:
                selector.unregister(sys.stdin.fileno())
            elif b"\x03" in control and child.poll() is None:
                child.send_signal(signal.SIGINT)
            else:
                os.write(master, control)
        else:
            try:
                output = os.read(master, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                drained = True
            else:
                if output:
                    os.write(sys.stdout.fileno(), output)
                else:
                    drained = True
    if child.poll() is not None:
        try:
            output = os.read(master, 65536)
        except BlockingIOError:
            continue
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            drained = True
        else:
            if output:
                os.write(sys.stdout.fileno(), output)
            else:
                drained = True
selector.close()
os.close(master)
status = child.wait()
sys.exit(0 if status in (0, 130, -signal.SIGINT) else (status if status >= 0 else 1))
`;

    async function launchInstalledPresentation(mode) {
      const presentationArguments = mode === "minimal" ? ["--ui", "minimal"] : [];
      const command = [
        join(binDirectory, "sypi"),
        "--socket-path",
        socketPath,
        "--user-credential",
        credentialPath,
        ...presentationArguments,
      ];
      const uiProcess = spawn("python3", ["-c", ptySupervisor, ...command], {
        cwd: physicalWorkspaceDirectory,
        env: installEnvironment,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const ptyLineReader = createInterface({ input: uiProcess.stderr });
      let output = "";
      let diagnostic = "";
      let terminalInfo;
      let exit;
      let processError;
      let resolveReady;
      let readinessTimer;
      let readySettled = false;
      const readyScreen = new Promise((resolveReadyPromise) => {
        resolveReady = resolveReadyPromise;
      });
      const exitPromise = new Promise((resolveExitPromise) => {
        uiProcess.once("error", (error) => {
          processError = error;
          checkReady();
        });
        uiProcess.once("close", (code, signal) => {
          exit = { code, signal };
          resolveExitPromise(exit);
          checkReady();
        });
      });

      function waitForExit(timeoutMs, message) {
        if (exit) return Promise.resolve(exit);
        let timer;
        return Promise.race([
          exitPromise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(message)), timeoutMs);
          }),
        ]).finally(() => clearTimeout(timer));
      }

      function checkReady() {
        if (readySettled) return;
        if (processError) {
          settleReady({ error: processError });
          return;
        }
        if (exit) {
          settleReady({
            error: new Error(
              `PTY supervisor exited before ${mode} UI was ready: ${JSON.stringify(exit)} ${diagnostic}\n${terminalText(output).slice(-2_000)}`,
            ),
          });
          return;
        }
        const screen = terminalText(output);
        if (
          terminalInfo &&
          [
            "SyPi",
            "Session",
            "Profiles",
            "Approvals",
            "Default",
            "connected",
            "No runtime messages yet",
          ].every((text) => screen.includes(text))
        ) {
          settleReady({ info: terminalInfo, screen });
        }
      }

      function settleReady(result) {
        if (readySettled) return;
        readySettled = true;
        clearTimeout(readinessTimer);
        resolveReady(result);
      }

      uiProcess.stdout.setEncoding("utf8");
      uiProcess.stdout.on("data", (chunk) => {
        output = (output + chunk).slice(-512 * 1024);
        checkReady();
      });
      ptyLineReader.on("line", (line) => {
        if (line.startsWith("SYPI_PTY_START "))
          terminalInfo = JSON.parse(line.slice("SYPI_PTY_START ".length));
        else diagnostic = (diagnostic + line + "\n").slice(-8_192);
        checkReady();
      });

      let forcedClientTermination = false;
      let processCleanupError;
      try {
        readinessTimer = setTimeout(() => {
          settleReady({
            error: new Error(
              `timed out waiting for ${mode} native client output: ${diagnostic}\n${terminalText(output).slice(-2_000)}`,
            ),
          });
        }, 8_000);
        const ready = await readyScreen;
        if ("error" in ready) throw ready.error;
        const { info, screen } = ready;
        assert.equal(info.processGroup, info.parentProcessGroup);
        assert.equal(info.parentSessionId, info.sessionId);
        assert.equal(info.clientGroup, info.processGroup);
        assert.equal(info.clientSession, info.sessionId);
        assert.equal(info.columns, 100);
        assert.equal(info.rows, 32);
        assert.equal(info.stdinIsTty, true);
        assert.equal(info.stdoutIsTty, true);
        assert.equal(info.clientGroup, info.processGroup);
        assert.equal(info.clientSession, info.sessionId);
        assert.ok(
          output.includes("\x1b["),
          "installed client must render through terminal control output",
        );
        if (mode === "full") assert.match(screen, /Synthryn/u);
        else assert.doesNotMatch(screen, /Synthryn/u);
        assert.doesNotMatch(screen, /\b(?:loading|error|failed|disconnected)\b/iu);

        uiProcess.stdin.end("\x03");
        const result = await waitForExit(6_000, `${mode} client did not exit after Ctrl-C`);
        assert.deepEqual(result, { code: 0, signal: null }, diagnostic);
      } finally {
        if (!exit && !uiProcess.stdin.destroyed) {
          uiProcess.stdin.end("\x03");
          await waitForExit(4_000, `${mode} client cleanup timed out`).catch(() => undefined);
        }
        if (!exit) {
          forcedClientTermination = true;
          if (terminalInfo?.clientPid) {
            try {
              process.kill(terminalInfo.clientPid, "SIGTERM");
            } catch {}
          }
          await waitForExit(2_000, `${mode} client termination timed out`).catch(() => undefined);
        }
        if (!exit) {
          if (terminalInfo?.clientPid) {
            try {
              process.kill(terminalInfo.clientPid, "SIGKILL");
            } catch {}
          }
          uiProcess.kill("SIGKILL");
          await waitForExit(2_000, `${mode} client kill timed out`).catch(() => undefined);
        }
        ptyLineReader.close();
        if (!exit) cleanupIncomplete = true;
        else {
          try {
            assert.equal(
              processIsAlive(uiProcess.pid),
              false,
              "PTY supervisor remains after close",
            );
            if (terminalInfo)
              assert.equal(
                processIsAlive(terminalInfo.clientPid),
                false,
                "installed UI remains after close",
              );
          } catch (error) {
            cleanupIncomplete = true;
            processCleanupError = error;
          }
        }
      }
      if (processCleanupError) throw processCleanupError;
      assert.equal(forcedClientTermination, false, `${mode} client required forced termination`);
      assert.equal(
        cleanupIncomplete,
        false,
        `owned client processes remain; preserving ${scratch}`,
      );
    }

    await launchInstalledPresentation("full");
    await launchInstalledPresentation("minimal");

    runtimeProcess.kill("SIGTERM");
    await waitForLine(
      (line) => line === "Waiting for admitted work to settle before shutdown.",
      "graceful shutdown",
      8_000,
    );
    const exit = await waitForRuntimeExit(8_000);
    assert.deepEqual(exit, { code: 0, signal: null }, stderr);
    assert.equal(existsSync(socketPath), false);
    assert.equal(existsSync(join(physicalStateDirectory, "journal.sqlite")), true);
    assert.equal(readFileSync(preservedWorkspaceFile, "utf8"), "preserve this workspace file\n");
  } finally {
    if (runtimeProcess && !runtimeExit) {
      runtimeProcess.kill("SIGTERM");
      try {
        await waitForRuntimeExit(5_000);
      } catch {
        forcedTermination = true;
        runtimeProcess.kill("SIGKILL");
        await waitForRuntimeExit(5_000).catch(() => undefined);
      }
      if (!runtimeExit) cleanupIncomplete = true;
    }
    lineReader?.close();
    if (!cleanupIncomplete) rmSync(scratch, { recursive: true, force: true });
  }
  assert.equal(forcedTermination, false, "runtime required forced termination during cleanup");
  assert.equal(cleanupIncomplete, false, `owned processes remain; preserving ${scratch}`);
});
