import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const CASE_NAME = "missing native asset refuses without changing saved state";
const PROFILE_LABEL = "Missing Native Asset Fixture";
const REPLY_TEXT = "The saved view survives a missing native asset.";

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function jsonData(value) {
  const serialized = JSON.stringify(value);
  assert.ok(serialized !== undefined, "expected a JSON-compatible runtime value");
  return JSON.parse(serialized);
}

function requiredArchive() {
  const path = process.env["SYPI_CURRENT_ARCHIVE"];
  const expectedHash = process.env["SYPI_CURRENT_ARCHIVE_SHA256"];
  assert.ok(path, "SYPI_CURRENT_ARCHIVE must name the prepared package archive");
  assert.ok(expectedHash, "SYPI_CURRENT_ARCHIVE_SHA256 must identify the package archive");
  assert.ok(path.startsWith("/"), "SYPI_CURRENT_ARCHIVE must be absolute");
  assert.equal(realpathSync(path), path, "SYPI_CURRENT_ARCHIVE must be canonical");
  assert.match(expectedHash, /^[a-f0-9]{64}$/u, "archive identity must be SHA-256");
  assert.equal(hash(readFileSync(path)), expectedHash, "prepared archive identity changed");
  return path;
}

async function loadCandidate(packageRoot) {
  const compiled = (relativePath) => pathToFileURL(join(packageRoot, "dist", relativePath)).href;
  const [runtime, profiles, views, journal] = await Promise.all([
    import(compiled("packages/runtime/src/main.js")),
    import(compiled("packages/runtime/src/profiles/private-store.js")),
    import(compiled("packages/runtime/src/storage/session-views.js")),
    import(compiled("packages/runtime/src/storage/journal.js")),
  ]);
  return { runtime, profiles, views, journal };
}

function regularFileBytes(roots) {
  const files = new Map();
  const visit = (root, directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(root, path);
      else if (entry.isFile())
        files.set(`${root}/${path.slice(root.length + 1)}`, readFileSync(path));
    }
  };
  for (const root of roots) visit(root, root);
  return files;
}

function runDamagedApplication(script, args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let killTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 1_000);
    }, 15_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (timedOut) {
        reject(new Error(`damaged application exceeded 15000 ms; signal=${signal}`));
      } else {
        resolve({ code, signal, stdout, stderr });
      }
    });
  });
}

void test(CASE_NAME, { timeout: 120_000 }, async () => {
  assert.equal(process.version, "v22.23.2", "run with the prepared Node 22.23.2 executable");
  const archive = requiredArchive();
  const temporary = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-missing-native-")));
  const intactPrefix = join(temporary, "intact-prefix");
  const damagedPrefix = join(temporary, "damaged-prefix");
  const stateDirectory = join(temporary, "private-state");
  const workspaceDirectory = join(temporary, "workspace");
  const homeDirectory = join(temporary, "home");
  const tempDirectory = join(temporary, "tmp");
  for (const directory of [
    intactPrefix,
    damagedPrefix,
    stateDirectory,
    workspaceDirectory,
    homeDirectory,
    join(homeDirectory, ".config"),
    tempDirectory,
  ]) {
    mkdirSync(directory, { mode: 0o700 });
    assert.equal(realpathSync(directory), directory);
  }

  const intactRoot = join(intactPrefix, "package");
  const damagedRoot = join(damagedPrefix, "package");
  const nativeRelativePath = "node_modules/@sytui/host-node/dist/native/sytui-napi.node";
  const intactNativePath = join(intactRoot, nativeRelativePath);
  const damagedNativePath = join(damagedRoot, nativeRelativePath);
  const damagedMain = join(damagedRoot, "dist/apps/tui/src/main.js");
  let application;
  let journalOwner;
  let bodyFailure;
  let bodyFailed = false;
  const cleanupErrors = [];
  const closeJournal = async () => {
    const owner = journalOwner;
    journalOwner = undefined;
    await owner?.close();
  };

  try {
    for (const prefix of [intactPrefix, damagedPrefix]) {
      execFileSync("tar", ["-xzf", archive, "-C", prefix], {
        stdio: "pipe",
        timeout: 30_000,
      });
      assert.ok(existsSync(join(prefix, "package/dist/apps/tui/src/main.js")));
    }
    assert.ok(existsSync(intactNativePath));
    assert.ok(existsSync(damagedNativePath));

    const candidate = await loadCandidate(intactRoot);
    const profileId = randomUUID();
    const credentialReference = "missing-native-fixture-credential";
    const modelReference = "missing-native-fixture-model";
    const schemas = {
      authReferences: {
        kind: "object",
        fields: {
          credentialReference: { kind: "string", binding: "credential" },
          modelReference: { kind: "string", binding: "model" },
        },
      },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    };
    const sections = {
      authReferences: { local: { credentialReference, modelReference } },
      appearance: { local: { theme: "dark" } },
      permissionRequests: { local: {} },
      pluginConfiguration: { local: { fixturePlugin: { enabled: true } } },
    };
    const profileCatalog = candidate.profiles.openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      builtin: {
        revision: "missing-native-fixture-v1",
        sections: {
          authReferences: { credentialReference, modelReference },
          appearance: { theme: "light" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: {
        credential: new Set([credentialReference]),
        model: new Set([modelReference]),
      },
      stateDirectory,
      workspaceDirectory,
    });
    assert.equal(
      profileCatalog.createProfile(profileId, PROFILE_LABEL, sections).status,
      "created",
    );
    assert.match(profileId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu);
    const profileStore = candidate.profiles.openPrivateProfileStore({
      stateDirectory,
      workspaceDirectory,
    });
    const baselineProfile = jsonData(profileStore.loadProfile(profileId));
    assert.equal(baselineProfile.status, "available");
    assert.equal(baselineProfile.definition.id, profileId);
    assert.equal(baselineProfile.definition.displayName, PROFILE_LABEL);
    assert.deepEqual(
      Object.keys(baselineProfile.definition.sections).toSorted(),
      Object.keys(sections).toSorted(),
    );

    const identity = {
      runtimeId: `private-${hash(Buffer.from(realpathSync(stateDirectory))).slice(0, 32)}`,
      historyId: "private-history-v1",
      sessionId: profileId,
    };
    const scope = {
      identity,
      clientId: "private-user",
      submissionId: "missing-native-fixture-submission",
    };
    journalOwner = await candidate.journal.openJournal(join(stateDirectory, "journal.sqlite"));
    const admission = await journalOwner.admit({ scope, payload: { text: "saved fixture" } });
    assert.equal(admission.sequence, "1");
    await journalOwner.recordIntent(scope, "fixture-effect", { kind: "synthetic" });
    await journalOwner.recordResult(scope, "fixture-effect", "completed");
    const savedReceipt = await journalOwner.readSubmission(scope);
    assert.ok(savedReceipt);
    assert.equal(savedReceipt.recovery, "completed");
    assert.equal(savedReceipt.effects.length, 1);
    assert.equal(await journalOwner.lastSequence(), "3");
    const sequence = await journalOwner.lastSequence();
    await closeJournal();

    const views = candidate.views.openSessionViewStore({ stateDirectory, workspaceDirectory });
    assert.equal(
      views.saveSessionView({
        identity,
        clientId: scope.clientId,
        submissionId: scope.submissionId,
        profileId,
        sequence: savedReceipt.admissionSequence,
        status: "completed",
        text: REPLY_TEXT,
        journal: savedReceipt,
      }),
      "saved",
    );
    const savedViews = views.loadSessionView(identity);
    assert.equal(savedViews.length, 1);
    assert.equal(savedViews[0]?.text, REPLY_TEXT);
    const profileBytes = regularFileBytes([join(stateDirectory, "profiles")]);
    const viewBytes = regularFileBytes([join(stateDirectory, "session-views")]);

    application = await candidate.runtime.startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
    });
    assert.ok(existsSync(application.socketPath), "the damaged TUI must attach to a real service");
    assert.ok(existsSync(application.credentialPaths.user));
    const stateBeforeRefusal = regularFileBytes([stateDirectory, workspaceDirectory]);

    rmSync(damagedNativePath);
    assert.equal(existsSync(damagedNativePath), false);
    assert.equal(existsSync(intactNativePath), true, "only the temporary damaged copy may change");
    const attempt = await runDamagedApplication(
      damagedMain,
      [
        "--socket-path",
        application.socketPath,
        "--user-credential",
        application.credentialPaths.user,
        "--ui",
        "minimal",
      ],
      {
        cwd: workspaceDirectory,
        env: {
          ...process.env,
          HOME: homeDirectory,
          TMPDIR: tempDirectory,
          XDG_CONFIG_HOME: join(homeDirectory, ".config"),
        },
      },
    );
    assert.notEqual(attempt.code, 0, "the TUI must refuse startup without its native asset");
    assert.equal(attempt.signal, null, "the native loader should refuse normally, not be killed");
    const output = `${attempt.stdout}\n${attempt.stderr}`;
    assert.equal(output.trim(), "the selected native artifact is missing");
    assert.doesNotMatch(output, /usage:|--state-directory is required|attach mode requires/u);
    assert.deepEqual(
      regularFileBytes([stateDirectory, workspaceDirectory]),
      stateBeforeRefusal,
      "the failed attach must not change saved state or workspace bytes",
    );

    await application.waitForActiveDispatches();
    await application.close();
    application = undefined;

    const reopenedProfile = profileStore.loadProfile(profileId);
    assert.deepEqual(jsonData(reopenedProfile), baselineProfile);
    assert.deepEqual(jsonData(views.loadSessionView(identity)), jsonData(savedViews));
    journalOwner = await candidate.journal.openJournal(join(stateDirectory, "journal.sqlite"));
    assert.deepEqual(jsonData(await journalOwner.readSubmission(scope)), jsonData(savedReceipt));
    assert.equal(await journalOwner.lastSequence(), sequence);
    await closeJournal();
    assert.deepEqual(regularFileBytes([join(stateDirectory, "profiles")]), profileBytes);
    assert.deepEqual(regularFileBytes([join(stateDirectory, "session-views")]), viewBytes);
    assert.equal(hash(readFileSync(archive)), process.env["SYPI_CURRENT_ARCHIVE_SHA256"]);
  } catch (error) {
    bodyFailed = true;
    bodyFailure = error;
  } finally {
    const cleanup = async (action) => {
      try {
        await action();
      } catch (error) {
        cleanupErrors.push(error);
      }
    };
    await cleanup(closeJournal);
    if (application) {
      await cleanup(() => application.waitForActiveDispatches());
      await cleanup(() => application.close());
    }
    await cleanup(() => rmSync(temporary, { recursive: true, force: true }));
  }
  if (bodyFailed) {
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [bodyFailure, ...cleanupErrors],
        "native refusal and cleanup failed",
      );
    }
    throw bodyFailure;
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, "native refusal fixture cleanup failed");
  }
});
