import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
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

const CASE_NAME = "private forward reopen preserves profiles and never replays work";
const PROFILE_LABEL = "Forward Reopen Candidate";
const REPLY_TEXT = "The compiled baseline response remains available.";

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function jsonData(value) {
  const serialized = JSON.stringify(value);
  assert.ok(serialized !== undefined, "expected a JSON-compatible runtime value");
  return JSON.parse(serialized);
}

function requiredArchive(pathVariable, hashVariable) {
  const path = process.env[pathVariable];
  const expectedHash = process.env[hashVariable];
  assert.ok(path, `${pathVariable} must name a prepared package archive`);
  assert.ok(expectedHash, `${hashVariable} must identify the prepared package archive`);
  assert.ok(path.startsWith("/"), `${pathVariable} must be an absolute archive path`);
  assert.equal(realpathSync(path), path, `${pathVariable} must be a canonical archive path`);
  assert.match(expectedHash, /^[a-f0-9]{64}$/u, `${hashVariable} must be a SHA-256 identity`);
  assert.equal(hash(readFileSync(path)), expectedHash, `${pathVariable} archive identity changed`);
  return { path, expectedHash };
}

async function loadCandidate(packageRoot) {
  const compiled = (relativePath) => pathToFileURL(join(packageRoot, "dist", relativePath)).href;
  const [runtime, profiles, views, journal, connection, profilePeer, rpc] = await Promise.all([
    import(compiled("packages/runtime/src/main.js")),
    import(compiled("packages/runtime/src/profiles/private-store.js")),
    import(compiled("packages/runtime/src/storage/session-views.js")),
    import(compiled("packages/runtime/src/storage/journal.js")),
    import(compiled("packages/client/src/local-connection.js")),
    import(compiled("packages/client/src/remote-profile-peer.js")),
    import(compiled("packages/protocol/src/rpc-envelope.js")),
  ]);
  return {
    runtime,
    profiles,
    views,
    journal,
    connection,
    profilePeer,
    rpc,
  };
}

function profileConfiguration(credentialReference, modelReference) {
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
  const expectedValues = {
    authReferences: { credentialReference, modelReference },
    appearance: { theme: "dark" },
    permissionRequests: {},
    pluginConfiguration: { fixturePlugin: { mode: "retained", enabled: true } },
  };
  const sections = Object.fromEntries(
    Object.entries(expectedValues).map(([section, values]) => [section, { local: values }]),
  );
  return {
    schemas,
    expectedValues,
    sections,
    builtin: {
      revision: "private-runtime-v1",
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
  };
}

function deterministicProvider() {
  let requests = 0;
  const selection = {
    accountId: "forward-reopen-fixture-account",
    apiKey: "forward-reopen-fixture-key",
    model: "forward-reopen-fixture-model",
  };
  const fetcher = async () => {
    requests++;
    if (requests > 1) throw new Error("unexpected provider call while reopening saved state");
    const responseId = "forward-reopen-response";
    const messageId = "forward-reopen-message";
    const item = {
      id: messageId,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: REPLY_TEXT, annotations: [] }],
    };
    const events = [
      {
        type: "response.output_item.added",
        response_id: responseId,
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      },
      {
        type: "response.output_text.delta",
        response_id: responseId,
        item_id: messageId,
        output_index: 0,
        content_index: 0,
        delta: REPLY_TEXT,
      },
      {
        type: "response.output_text.done",
        response_id: responseId,
        item_id: messageId,
        output_index: 0,
        content_index: 0,
        text: REPLY_TEXT,
      },
      {
        type: "response.output_item.done",
        response_id: responseId,
        output_index: 0,
        item,
      },
      {
        type: "response.completed",
        response_id: responseId,
        response: { id: responseId, status: "completed", output: [item] },
      },
    ];
    const body = events
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join("");
    return new Response(body, {
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  };
  return {
    label: "Deterministic forward-reopen fixture · no network",
    credentialReference: "forward-reopen-fixture-credential",
    modelReference: "forward-reopen-fixture-model",
    selection,
    fetcher,
    requests: () => requests,
  };
}

function directoryBytes(directory) {
  return new Map(
    readdirSync(directory)
      .toSorted()
      .filter((name) => name.endsWith(".json"))
      .map((name) => [name, readFileSync(join(directory, name))]),
  );
}

void test(CASE_NAME, { timeout: 120_000 }, async () => {
  assert.equal(process.version, "v22.23.2", "run with the prepared Node 22.23.2 executable");
  const baselineArchive = requiredArchive("SYPI_BASELINE_ARCHIVE", "SYPI_BASELINE_ARCHIVE_SHA256");
  const currentArchive = requiredArchive("SYPI_CURRENT_ARCHIVE", "SYPI_CURRENT_ARCHIVE_SHA256");
  const temporary = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-forward-reopen-")));
  const baselinePrefix = join(temporary, "baseline-prefix");
  const currentPrefix = join(temporary, "current-prefix");
  const stateDirectory = join(temporary, "private-state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(baselinePrefix, { mode: 0o700 });
  mkdirSync(currentPrefix, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  assert.equal(realpathSync(stateDirectory), stateDirectory);
  assert.equal(realpathSync(workspaceDirectory), workspaceDirectory);

  const baselineRoot = join(baselinePrefix, "package");
  const currentRoot = join(currentPrefix, "package");
  let baselineApplication;
  let baselineConnection;
  let currentApplication;
  let currentConnection;
  let journalOwner;
  let bodyFailed = false;
  let bodyFailure;
  const cleanupErrors = [];
  const releaseJournal = async () => {
    const owner = journalOwner;
    journalOwner = undefined;
    await owner?.close();
  };
  try {
    for (const [archive, prefix] of [
      [baselineArchive.path, baselinePrefix],
      [currentArchive.path, currentPrefix],
    ]) {
      execFileSync("tar", ["-xzf", archive, "-C", prefix], {
        stdio: "pipe",
        timeout: 30_000,
      });
      assert.ok(existsSync(join(prefix, "package/package.json")));
      assert.ok(existsSync(join(prefix, "package/dist/packages/runtime/src/main.js")));
    }

    const baseline = await loadCandidate(baselineRoot);
    const current = await loadCandidate(currentRoot);
    const artifactFormats = [];
    for (const name of ["baseline", "current"]) {
      const candidate = name === "baseline" ? baseline : current;
      const path = join(temporary, `${name}-format.sqlite`);
      const journal = await candidate.journal.openJournal(path);
      await journal.close();
      const database = new DatabaseSync(path);
      try {
        const format = database
          .prepare("SELECT value FROM journal_meta WHERE key = 'format'")
          .get().value;
        assert.match(format, /^journal-candidate-v\d+/u);
        artifactFormats.push(format);
      } finally {
        database.close();
      }
    }
    const [baselineFormat, currentFormat] = artifactFormats;
    const baselineVersion = Number(/^journal-candidate-v(\d+)/u.exec(baselineFormat)[1]);
    const currentVersion = Number(/^journal-candidate-v(\d+)/u.exec(currentFormat)[1]);
    assert.ok(currentVersion >= baselineVersion, "the candidate must not downgrade the baseline");
    const provider = deterministicProvider();
    const profileId = randomUUID();
    const { schemas, expectedValues, sections, builtin, bindings } = profileConfiguration(
      provider.credentialReference,
      provider.modelReference,
    );
    const baselineCatalog = baseline.profiles.openPrivateProfileCatalog({
      profiles: new Map(),
      schemas,
      builtin,
      bindings,
      stateDirectory,
      workspaceDirectory,
    });
    const created = baselineCatalog.createProfile(profileId, PROFILE_LABEL, sections);
    assert.equal(created.status, "created");
    assert.match(profileId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu);
    assert.deepEqual(
      Object.keys(created.profile.sections).toSorted(),
      Object.keys(expectedValues).toSorted(),
    );

    baselineApplication = await baseline.runtime.startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    baselineConnection = await baseline.connection.connectPrivateLocalService({
      socketPath: baselineApplication.socketPath,
      credentialPath: baselineApplication.credentialPaths.user,
    });
    const baselinePeer = baseline.profilePeer.createRemoteProfilePeer(baselineConnection);
    const baselineWorkspace = await baselinePeer.openWorkspace();
    assert.deepEqual(jsonData(baselineWorkspace.runtime.profile), {
      id: profileId,
      label: PROFILE_LABEL,
    });
    assert.equal(baselineWorkspace.profiles.length, 1);
    const baselineResolved = await baselinePeer.loadDraft(profileId);
    assert.ok(Object.entries(expectedValues).length > 0, "expected sections exist");
    for (const [section, values] of Object.entries(expectedValues)) {
      assert.deepEqual(jsonData(baselineResolved.sections[section].values), values);
    }

    const submissionWorkspace = await baselinePeer.openWorkspace();
    const ready = submissionWorkspace.runtime.projection.submissions.find(
      (submission) => submission.terminal === null,
    );
    assert.ok(ready, "the compiled baseline must expose a ready session for explicit work");
    const submissionId = randomUUID();
    const { promise: terminal, resolve: resolveTerminal } = Promise.withResolvers();
    const detachTerminal = baselineConnection.onFrame((frame) => {
      const envelope = baseline.rpc.parseRpcEnvelope(frame);
      if (
        envelope.kind === "notification" &&
        envelope.method === "runtime.session.terminal" &&
        envelope.params.submissionId === submissionId
      )
        resolveTerminal(envelope.params);
    });
    const responseFrame = await baselineConnection.sendFrame(
      baseline.rpc.encodeRpcRequest("client.session.submit", `forward-reopen-${submissionId}`, {
        sequenceId: submissionId,
        payload: { text: "Create one deterministic saved session view." },
        selectionRevision: submissionWorkspace.runtime.selectionRevision,
      }),
    );
    const submissionResponse = baseline.rpc.parseRpcEnvelope(responseFrame);
    assert.equal(submissionResponse.kind, "response");
    assert.ok("result" in submissionResponse);
    assert.equal(submissionResponse.result.status, "admitted");
    const completed = await terminal;
    detachTerminal();
    assert.equal(completed.status, "completed");
    assert.equal(
      provider.requests(),
      1,
      "the baseline submission should call its local fixture once",
    );

    const baselineAfterWork = await baselinePeer.openWorkspace();
    assert.equal(baselineAfterWork.runtime.transcript.at(-1)?.content, REPLY_TEXT);
    const identity = baselineAfterWork.runtime.projection.identity;
    const baselineCatalogEntry = baseline.profiles
      .openPrivateProfileStore({
        stateDirectory,
        workspaceDirectory,
      })
      .loadProfile(profileId);
    assert.equal(baselineCatalogEntry?.status, "available");
    const profileDefinition = baselineCatalogEntry.definition;
    assert.equal(profileDefinition.displayName, PROFILE_LABEL);
    assert.deepEqual(
      Object.keys(profileDefinition.sections).toSorted(),
      Object.keys(expectedValues).toSorted(),
    );
    const baselineProfileBytes = directoryBytes(join(stateDirectory, "profiles"));
    const baselineViewBytes = directoryBytes(join(stateDirectory, "session-views"));

    await baselineConnection.close();
    baselineConnection = undefined;
    await baselineApplication.waitForActiveDispatches();
    await baselineApplication.close();
    baselineApplication = undefined;

    journalOwner = await baseline.journal.openJournal(join(stateDirectory, "journal.sqlite"));
    const baselineViews = baseline.views.openSessionViewStore({
      stateDirectory,
      workspaceDirectory,
    });
    const viewsBeforeReopen = baselineViews.loadSessionView(identity);
    assert.equal(viewsBeforeReopen.length, 1);
    const view = viewsBeforeReopen[0];
    assert.equal(view?.profileId, profileId);
    assert.equal(view?.status, "completed");
    assert.equal(view?.text, REPLY_TEXT);
    const scope = {
      identity,
      clientId: view.clientId,
      submissionId: view.submissionId,
    };
    assert.deepEqual(jsonData(view.identity), jsonData(identity));
    assert.equal(view.submissionId, submissionId);
    const receiptBeforeReopen = await journalOwner.readSubmission(scope);
    assert.ok(receiptBeforeReopen);
    assert.deepEqual(Object.keys(receiptBeforeReopen).toSorted(), [
      "admissionSequence",
      "effects",
      "payloadDigest",
      "queue",
      "recovery",
      "scope",
    ]);
    assert.equal(receiptBeforeReopen.queue.state, "completed");
    assert.deepEqual(Object.keys(receiptBeforeReopen.scope).toSorted(), [
      "clientId",
      "identity",
      "submissionId",
    ]);
    assert.deepEqual(Object.keys(receiptBeforeReopen.scope.identity).toSorted(), [
      "historyId",
      "runtimeId",
      "sessionId",
    ]);
    assert.deepEqual(jsonData(receiptBeforeReopen.scope), jsonData(scope));
    assert.equal(receiptBeforeReopen.admissionSequence, "1");
    assert.match(receiptBeforeReopen.payloadDigest, /^[a-f0-9]{64}$/u);
    assert.equal(receiptBeforeReopen.recovery, "completed");
    assert.equal(receiptBeforeReopen.effects.length, 1);
    const [providerEffect] = receiptBeforeReopen.effects;
    assert.deepEqual(Object.keys(providerEffect).toSorted(), [
      "effectId",
      "intentSequence",
      "operationDigest",
      "outcome",
      "recovery",
      "resultSequence",
    ]);
    const { operationDigest, ...providerEffectFields } = jsonData(providerEffect);
    assert.deepEqual(providerEffectFields, {
      effectId: "__sypi_file_loop_provider_round_1__",
      intentSequence: "3",
      outcome: "completed",
      recovery: "completed",
      resultSequence: "4",
    });
    assert.match(operationDigest, /^[a-f0-9]{64}$/u);
    assert.equal(view.sequence, receiptBeforeReopen.admissionSequence);
    assert.equal(view.canonicalSequence, "4");
    assert.equal(view.effectStatus, "completed");
    assert.deepEqual(jsonData(view.effects), [
      {
        effectId: "__sypi_file_loop_provider_round_1__",
        intentSequence: "3",
        resultSequence: "4",
        outcome: "completed",
        recovery: "completed",
      },
    ]);
    const sequenceBeforeReopen = await journalOwner.lastSequence();
    assert.equal(sequenceBeforeReopen, "5");
    assert.equal(sequenceBeforeReopen, receiptBeforeReopen.queue.terminalSequence);
    await releaseJournal();
    const beforeUpgrade = new DatabaseSync(join(stateDirectory, "journal.sqlite"));
    try {
      assert.equal(
        beforeUpgrade.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get().value,
        baselineFormat,
      );
    } finally {
      beforeUpgrade.close();
    }

    currentApplication = await current.runtime.startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    currentConnection = await current.connection.connectPrivateLocalService({
      socketPath: currentApplication.socketPath,
      credentialPath: currentApplication.credentialPaths.user,
    });
    const currentPeer = current.profilePeer.createRemoteProfilePeer(currentConnection);
    const reopenedWorkspace = await currentPeer.openWorkspace();
    assert.deepEqual(jsonData(reopenedWorkspace.runtime.profile), {
      id: profileId,
      label: PROFILE_LABEL,
    });
    assert.equal(reopenedWorkspace.profiles.length, 1);
    assert.deepEqual(jsonData(reopenedWorkspace.runtime.projection.identity), jsonData(identity));
    assert.deepEqual(
      jsonData(reopenedWorkspace.runtime.transcript),
      jsonData(baselineAfterWork.runtime.transcript),
    );
    const reopenedResolved = await currentPeer.loadDraft(profileId);
    for (const [section, values] of Object.entries(expectedValues)) {
      assert.deepEqual(jsonData(reopenedResolved.sections[section].values), values);
    }
    assert.equal(
      provider.requests(),
      1,
      "opening the saved session must not replay its provider request",
    );
    await currentConnection.close();
    currentConnection = undefined;
    await currentApplication.waitForActiveDispatches();
    await currentApplication.close();
    currentApplication = undefined;

    const reopenedProfile = current.profiles
      .openPrivateProfileStore({
        stateDirectory,
        workspaceDirectory,
      })
      .loadProfile(profileId);
    assert.deepEqual(
      jsonData(reopenedProfile),
      jsonData({ status: "available", definition: profileDefinition }),
    );
    assert.deepEqual(directoryBytes(join(stateDirectory, "profiles")), baselineProfileBytes);
    assert.deepEqual(directoryBytes(join(stateDirectory, "session-views")), baselineViewBytes);
    const currentViews = current.views.openSessionViewStore({ stateDirectory, workspaceDirectory });
    assert.deepEqual(jsonData(currentViews.loadSessionView(identity)), jsonData(viewsBeforeReopen));

    journalOwner = await current.journal.openJournal(join(stateDirectory, "journal.sqlite"));
    assert.equal(await journalOwner.lastSequence(), sequenceBeforeReopen);
    assert.deepEqual(
      jsonData(await journalOwner.readSubmission(scope)),
      jsonData(receiptBeforeReopen),
    );
    await releaseJournal();
    const afterUpgrade = new DatabaseSync(join(stateDirectory, "journal.sqlite"));
    try {
      assert.equal(
        afterUpgrade.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get().value,
        currentFormat,
      );
      assert.equal(
        afterUpgrade.prepare("SELECT count(*) AS count FROM journal_children_v7").get().count,
        0,
        "upgrading a session without delegated work must not invent child admissions",
      );
    } finally {
      afterUpgrade.close();
    }
    assert.equal(provider.requests(), 1, "reopening adds no provider call or journal receipt");

    const unsupportedDirectory = join(temporary, "unsupported-format-control");
    mkdirSync(unsupportedDirectory, { mode: 0o700 });
    const unsupportedJournalPath = join(unsupportedDirectory, "journal.sqlite");
    journalOwner = await current.journal.openJournal(unsupportedJournalPath);
    const formatScope = {
      identity: { runtimeId: randomUUID(), historyId: randomUUID(), sessionId: randomUUID() },
      clientId: "format-control-client",
      submissionId: "format-control-submission",
    };
    assert.equal(
      (await journalOwner.admit({ scope: formatScope, payload: { text: "format control" } }))
        .created,
      true,
    );
    await releaseJournal();
    const newerFormat = `journal-candidate-v${currentVersion + 1}-newer`;
    const formatDatabase = new DatabaseSync(unsupportedJournalPath);
    try {
      const changed = formatDatabase
        .prepare("UPDATE journal_meta SET value = ? WHERE key = 'format'")
        .run(newerFormat);
      assert.equal(Number(changed.changes), 1);
    } finally {
      formatDatabase.close();
    }
    const unsupportedBytes = readFileSync(unsupportedJournalPath);
    await assert.rejects(
      current.journal.openJournal(unsupportedJournalPath),
      new RegExp(
        `unsupported SQLite journal format ${newerFormat}; binary supports version ${currentVersion}; refusing downgrade`,
        "u",
      ),
    );
    assert.deepEqual(readFileSync(unsupportedJournalPath), unsupportedBytes);

    journalOwner = await current.journal.openJournal(join(stateDirectory, "journal.sqlite"));
    assert.equal(await journalOwner.lastSequence(), sequenceBeforeReopen);
    assert.deepEqual(
      jsonData(await journalOwner.readSubmission(scope)),
      jsonData(receiptBeforeReopen),
    );
    await releaseJournal();
    assert.equal(hash(readFileSync(baselineArchive.path)), baselineArchive.expectedHash);
    assert.equal(hash(readFileSync(currentArchive.path)), currentArchive.expectedHash);
    assert.equal(provider.requests(), 1);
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
    await cleanup(releaseJournal);
    await cleanup(() => baselineConnection?.close());
    if (baselineApplication) {
      await cleanup(() => baselineApplication.waitForActiveDispatches());
      await cleanup(() => baselineApplication.close());
    }
    await cleanup(() => currentConnection?.close());
    if (currentApplication) {
      await cleanup(() => currentApplication.waitForActiveDispatches());
      await cleanup(() => currentApplication.close());
    }
    await cleanup(() => rmSync(temporary, { recursive: true, force: true }));
  }
  if (bodyFailed) {
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [bodyFailure, ...cleanupErrors],
        "forward-reopen assertion and cleanup failed",
      );
    }
    throw bodyFailure;
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, "forward-reopen fixture cleanup failed");
  }
});
