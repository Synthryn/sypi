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
];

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
    assert.deepEqual([...manifest.bundleDependencies].toSorted(), [...RUNTIME_PACKAGES].toSorted());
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

test("private installed commands reach ready without rebuilding", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const archiveFiles = execFileSync("tar", ["-tzf", packedArchive], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 10_000,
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
    ...process.env,
    PATH: [dirname(process.execPath), binDirectory, basePath].filter(Boolean).join(delimiter),
  };

  let runtimeProcess;
  let runtimeExit;
  let runtimeExitPromise;
  let lineReader;
  let runtimeError;
  let stderr = "";
  let forcedTermination = false;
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
      { cwd: scratch, env: installEnvironment, stdio: "pipe", timeout: 60_000 },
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
        timeout: 10_000,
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
      20_000,
    );
    const socketLine = stdoutLines.find((line) => line.startsWith("Socket: "));
    assert.ok(stdoutLines.includes("SyPi private runtime ready"));
    assert.ok(socketLine);
    const socketPath = socketLine.slice("Socket: ".length);
    const credentialPath = credentialLine.slice("User credential: ".length);
    assert.equal(socketPath, join(physicalStateDirectory, "runtime.sock"));
    assert.equal(credentialPath, join(physicalStateDirectory, "runtime-user.token"));

    const clientSource = `
      import { pathToFileURL } from "node:url";
      const root = process.env["SYPI_INSTALLED_PACKAGE"];
      const socketPath = process.env["SYPI_TEST_SOCKET"];
      const credentialPath = process.env["SYPI_TEST_CREDENTIAL"];
      process.argv[1] = process.env["SYPI_NONEXISTENT_ENTRY"];
      const [local, peerModule] = await Promise.all([
        import(pathToFileURL(root + "/dist/packages/client/src/local-connection.js").href),
        import(pathToFileURL(root + "/dist/packages/client/src/remote-profile-peer.js").href),
      ]);
      const connection = await local.connectPrivateLocalService({ socketPath, credentialPath });
      try {
        const peer = peerModule.createRemoteProfilePeer(connection);
        const snapshot = await peer.openWorkspace();
        const profile = snapshot.profiles.find(({ id }) => id === snapshot.runtime.profile.id);
        if (!profile) throw new Error("the authenticated snapshot omitted its selected profile");
        const draft = await peer.loadDraft(profile.id);
        await import(pathToFileURL(root + "/dist/apps/tui/src/main.js").href);
        await import(pathToFileURL(root + "/dist/packages/runtime/src/main.js").href);
        process.stdout.write(JSON.stringify({
          profileCount: snapshot.profiles.length,
          profileLabel: profile.label,
          theme: draft.sections.appearance.values.theme,
          runtime: snapshot.runtime.projection.runtime,
          providerLabel: snapshot.providerLabel,
        }) + "\\n");
      } finally {
        await connection.close();
      }
    `;
    const clientOutput = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", clientSource],
      {
        cwd: physicalWorkspaceDirectory,
        env: {
          ...installEnvironment,
          SYPI_INSTALLED_PACKAGE: packageRoot,
          SYPI_TEST_SOCKET: socketPath,
          SYPI_TEST_CREDENTIAL: credentialPath,
          SYPI_NONEXISTENT_ENTRY: join(scratch, "no-entrypoint"),
        },
        encoding: "utf8",
        stdio: "pipe",
        timeout: 15_000,
      },
    );
    const clientSnapshot = JSON.parse(clientOutput.trim());
    assert.equal(clientSnapshot.profileCount, 1);
    assert.equal(clientSnapshot.profileLabel, "Default");
    assert.equal(clientSnapshot.theme, "light");
    assert.equal(clientSnapshot.runtime, "quiescent");
    assert.equal(clientSnapshot.providerLabel, "No provider binding configured");

    runtimeProcess.kill("SIGTERM");
    await waitForLine(
      (line) => line === "Waiting for admitted work to settle before shutdown.",
      "graceful shutdown",
      10_000,
    );
    const exit = await waitForRuntimeExit(10_000);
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
    }
    lineReader?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  assert.equal(forcedTermination, false, "runtime required forced termination during cleanup");
});
