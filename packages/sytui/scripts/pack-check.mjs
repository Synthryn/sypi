#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPackedExportTargets,
  publicExportSubpaths,
} from "../../../scripts/sytui/pack-smoke-support.mjs";
import {
  addPackedExternalPackage,
  assertInstalledRuntimeGraph,
  launchLocalRegistry,
  startLocalRegistry,
  tarballDigests,
} from "../../../scripts/sytui/pack-registry.mjs";

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_ROOT = resolve(PACKAGE_ROOT, "..");
const REPOSITORY_ROOT = resolve(PACKAGES_ROOT, "..");
const TYPESCRIPT_CLI = resolve(REPOSITORY_ROOT, "node_modules/typescript/bin/tsc");
const LEGAL_ASSETS = Object.freeze([
  Object.freeze({
    path: "LICENSE",
    canonicalPath: join(REPOSITORY_ROOT, "LICENSE"),
  }),
  Object.freeze({
    path: "THIRD-PARTY-NOTICES",
    canonicalPath: join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES"),
  }),
]);
const DOCUMENTATION_ASSETS = Object.freeze([
  "docs/api.md",
  "docs/migration-guide.md",
  "docs/quickstart.md",
  "STABILITY.md",
]);

function readManifest(directory) {
  const path = join(directory, "package.json");
  if (!existsSync(path)) {
    throw new Error(`missing package manifest: ${relative(REPOSITORY_ROOT, path)}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`invalid package manifest: ${relative(REPOSITORY_ROOT, path)}`, {
      cause: error,
    });
  }
  if (typeof manifest.name !== "string") {
    throw new Error(`package manifest has no name: ${relative(REPOSITORY_ROOT, path)}`);
  }
  return Object.freeze({ directory, manifest });
}

function packageEntries() {
  return new Map(
    readdirSync(PACKAGES_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^sytui(?:-|$)/u.test(entry.name))
      .map((entry) => {
        const packageEntry = readManifest(join(PACKAGES_ROOT, entry.name));
        return [packageEntry.manifest.name, packageEntry];
      }),
  );
}

function packageClosure(target, entries) {
  const order = [];
  const visited = new Set();
  const visiting = new Set();

  function visit(name) {
    if (visited.has(name)) return;
    const entry = entries.get(name);
    if (entry === undefined) {
      throw new Error(`${target.manifest.name} has no local package: ${name}`);
    }
    if (visiting.has(name)) throw new Error(`cyclic local package dependency at ${name}`);
    visiting.add(name);
    for (const dependency of Object.keys(entry.manifest.dependencies ?? {})) {
      if (entries.has(dependency)) visit(dependency);
    }
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  }

  visit(target.manifest.name);
  return order;
}

function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`${options.label} failed: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr]
      .filter((value) => typeof value === "string" && value.length > 0)
      .join("\n");
    throw new Error(
      `${options.label} failed with code ${String(result.status)}${output ? `\n${output}` : ""}`,
    );
  }
  return result.stdout;
}

function buildPackage(entry, environment) {
  runCommand(NPM_COMMAND, ["run", "build", "--silent"], {
    cwd: entry.directory,
    env: environment,
    label: `building ${entry.manifest.name}`,
  });
}

function packedMetadata(tarball, name, environment) {
  const output = runCommand(TAR_COMMAND, ["-xOf", tarball, "package/package.json"], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `reading packed metadata for ${name}`,
  });
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`packed ${name} metadata is not valid JSON`, { cause: error });
  }
}

function assertLegalAssets(entry) {
  const declaredFiles = entry.manifest.files;
  if (!Array.isArray(declaredFiles)) {
    throw new Error(`${entry.manifest.name} must declare a files allowlist`);
  }
  for (const asset of LEGAL_ASSETS) {
    if (!declaredFiles.includes(asset.path)) {
      throw new Error(`${entry.manifest.name} files allowlist omits ${asset.path}`);
    }
    const packagePath = join(entry.directory, asset.path);
    if (!existsSync(packagePath)) {
      throw new Error(`${entry.manifest.name} is missing ${asset.path}`);
    }
    const packageBytes = readFileSync(packagePath);
    const canonicalBytes = readFileSync(asset.canonicalPath);
    if (!packageBytes.equals(canonicalBytes)) {
      throw new Error(`${entry.manifest.name} ${asset.path} differs from canonical attribution`);
    }
  }
}

function assertPackedArchive(name, sourceManifest, tarball, environment) {
  const archive = runCommand(TAR_COMMAND, ["-tf", tarball], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    label: `listing packed ${name}`,
  });
  const files = new Set(archive.split(/\r?\n/u).filter(Boolean));
  for (const required of [
    "package/package.json",
    "package/README.md",
    "package/dist/index.js",
    "package/dist/index.d.ts",
    ...LEGAL_ASSETS.map((asset) => `package/${asset.path}`),
  ]) {
    if (!files.has(required)) throw new Error(`packed ${name} is missing ${required}`);
  }
  if (DOCUMENTATION_ASSETS.some((documentation) => sourceManifest.files.includes(documentation))) {
    for (const documentation of DOCUMENTATION_ASSETS) {
      if (!files.has(`package/${documentation}`)) {
        throw new Error(`packed ${name} is missing documentation ${documentation}`);
      }
    }
  }
  if ([...files].some((file) => /(?:^|\/)src(?:\/|$)/u.test(file))) {
    throw new Error(`packed ${name} includes source files`);
  }
  const manifest = packedMetadata(tarball, name, environment);
  for (const field of [
    "name",
    "version",
    "private",
    "license",
    "type",
    "main",
    "types",
    "exports",
    "dependencies",
    "peerDependencies",
    "files",
    "engines",
  ]) {
    if (JSON.stringify(manifest[field]) !== JSON.stringify(sourceManifest[field])) {
      throw new Error(`packed ${name} changed its ${field} metadata`);
    }
  }
  assertPackedExportTargets(name, manifest, files);
  for (const asset of LEGAL_ASSETS) {
    const packed = runCommand(TAR_COMMAND, ["-xOf", tarball, `package/${asset.path}`], {
      cwd: REPOSITORY_ROOT,
      env: environment,
      label: `reading packed ${asset.path} for ${name}`,
    });
    const canonical = readFileSync(asset.canonicalPath, "utf8");
    if (packed !== canonical) {
      throw new Error(`packed ${name} ${asset.path} differs from canonical attribution`);
    }
  }
}

function packPackage(entry, destination, environment, validateLegalAssets = true) {
  if (validateLegalAssets) assertLegalAssets(entry);
  let records;
  try {
    records = JSON.parse(
      runCommand(
        NPM_COMMAND,
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          destination,
          "--json",
          "--loglevel=error",
        ],
        { cwd: entry.directory, env: environment, label: `packing ${entry.manifest.name}` },
      ),
    );
  } catch (error) {
    throw new Error(`packing ${entry.manifest.name} returned invalid npm metadata`, {
      cause: error,
    });
  }
  const filename = records[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error(`packing ${entry.manifest.name} returned no tarball`);
  }
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) {
    throw new Error(`packing ${entry.manifest.name} did not create ${filename}`);
  }
  const digest = tarballDigests(tarball);
  const record = records[0];
  if (record?.shasum !== digest.sha1 || record?.integrity !== digest.integrity) {
    throw new Error(
      `packing ${entry.manifest.name} returned digests that do not match its tarball bytes`,
    );
  }
  if (validateLegalAssets) {
    assertPackedArchive(entry.manifest.name, entry.manifest, tarball, environment);
  }
  return tarball;
}

function publicImportEntries(name, manifest) {
  return publicExportSubpaths(manifest.exports).map((subpath) => ({
    kind: subpath === "./package.json" ? "json" : "module",
    specifier: subpath === "." ? name : `${name}/${subpath.slice(2)}`,
  }));
}

const PACKED_TAKEOVER_CONTRACT = String.raw`
const takeoverFacade = await import(packageNames[0]);
const takeoverUi = await import([packageNames[0], "ui"].join("/"));

function packedValue(result, label) {
  assert.equal(result?.ok, true, label);
  return result.value;
}

function packedFailure(result, label) {
  assert.equal(result?.ok, false, label);
  assert.equal(result.error?.redacted, true, label + ": error crossed the public boundary");
  return result.error;
}

for (const [surface, module, names] of [
  ["startup", takeoverFacade, ["createApp", "runApp"]],
  ["model", takeoverFacade, ["createAppSource", "createSytuiRenderRoot"]],
  ["transcript", takeoverUi, ["Transcript", "Markdown", "AgentStream"]],
  ["tools", takeoverUi, ["StructuredToolParts"]],
  ["approvals", takeoverUi, ["ApprovalQueue", "ApprovalQueueController"]],
  ["questions", takeoverUi, ["QuestionQueue", "QuestionQueueController"]],
  ["notifications", takeoverUi, ["Toast", "ToastStack", "StatusState"]],
  ["editor", takeoverUi, ["Editor", "DocumentEditor", "Input", "Composer"]],
  ["failure", takeoverFacade, ["SytuiAppError"]],
  ["failure", takeoverUi, ["FailureState"]],
  ["images", takeoverUi, ["Image", "Media"]],
]) {
  for (const name of names) {
    assert.equal(typeof module[name], "function", surface + ": missing packed export " + name);
  }
}

for (const [surface, name] of [
  ["auth", "createSytuiAuthAdapter"],
  ["settings", "createSytuiSettingsSource"],
  ["settings", "createSytuiSettingsForm"],
  ["external-editor", "createSytuiExternalEditorAdapter"],
  ["rollback", "runSytuiTransaction"],
]) {
  assert.equal(typeof takeoverFacade[name], "function", surface + ": missing adapter bridge " + name);
}

for (const [surface, name] of [
  ["extensions", "createSytuiExtensionAdapter"],
  ["physical-routes", "createSytuiPhysicalRoute"],
  ["mobile-accessibility", "createSytuiAccessibilityHost"],
  ["trusted-performance", "createSytuiPerformanceReceipt"],
]) {
  if (surface === "extensions") {
    assert.equal(typeof takeoverFacade[name], "function", surface + ": missing adapter bridge " + name);
  } else {
    assert.equal(name in takeoverFacade, false, surface + ": deferred row invented a facade export");
  }
}
assert.equal("Terminal" in takeoverFacade, false, "terminal ownership leaked as a singleton");

const extensionProfile = {
  profileId: "packed.component:0.1",
  revision: "0.1",
  memoryBytes: 4096,
  stackBytes: 1024,
  executionMicros: 1000,
  hostCallMicros: 500,
  messageBytes: 4096,
  sceneNodes: 8,
  sceneDepth: 8,
  pendingTasks: 2,
  eventsPerSecond: 8,
  outputBytes: 100000,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 2,
};
const extensionManifest = {
  manifestRevision: "0.1",
  packageId: "packed.component",
  artifactVersion: "1.0.0",
  artifactDigest: "a".repeat(64),
  contractId: "sytui.core",
  contractRevision: "0.8",
  semanticHash: "b".repeat(64),
  extensionApi: ">=0.4 <0.5",
  contributionId: "packed.surface",
  installationId: "packed.install",
  instanceId: "packed.instance",
  displayName: "Packed component",
  extensionClass: "component",
  imports: [],
  capabilityRequests: [],
  resourceProfile: extensionProfile,
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "Packed", source: "https://example.test" },
  provenanceDigest: null,
};
const extensionPolicy = {
  importAllowlist: [],
  supportedCapabilities: [],
  applicationCapabilities: [],
  userCapabilities: [],
  resourceLimits: extensionProfile,
  extensionApiVersion: "0.4",
};
const extensionRunner = {
  start: () => Promise.resolve({ kind: "ready", memoryBytes: 1, imports: [] }),
  turn: () => Promise.resolve({ kind: "trap", trapCode: "unused" }),
  stop: () => Promise.resolve(undefined),
  forceDispose: () => undefined,
};
const extensionExecutionGate = {
  run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }),
};
const extensionMalformed = takeoverFacade.createSytuiExtensionAdapter({
  manifest: null,
  policy: null,
  runner: extensionRunner,
  executionGate: extensionExecutionGate,
});
packedFailure(extensionMalformed, "extension malformed admission");
const extensionUnavailable = takeoverFacade.createSytuiExtensionAdapter({
  manifest: {
    ...extensionManifest,
    capabilityRequests: [{ capability: "task.timer", required: true, scope: "instance" }],
  },
  policy: extensionPolicy,
  runner: extensionRunner,
  executionGate: extensionExecutionGate,
});
const extensionUnavailableError = packedFailure(
  extensionUnavailable,
  "extension unavailable capability",
);
assert.equal(extensionUnavailableError.code, "SYTUI_COMPONENT_CAPABILITY_DENIED");
const extension = packedValue(
  takeoverFacade.createSytuiExtensionAdapter({
    manifest: extensionManifest,
    policy: extensionPolicy,
    runner: extensionRunner,
    executionGate: extensionExecutionGate,
  }),
  "extension admission",
);
assert.equal(packedValue(await extension.start(), "extension start").generation, "1");
assert.equal(packedValue(await extension.close(), "extension close").alreadyClosed, false);
packedFailure(
  await extension.dispatch({
    instanceId: "packed.instance",
    generation: "1",
    expectedRevision: null,
    payload: { command: "late" },
  }),
  "extension after close",
);

const unavailableAuth = takeoverFacade.createSytuiAuthAdapter();
packedFailure(
  await unavailableAuth.dispatch({ type: "login", requestId: "missing-handler" }),
  "auth without an application handler",
);
unavailableAuth.dispose();

const authEvents = [];
const auth = takeoverFacade.createSytuiAuthAdapter({
  onAction(action, snapshot) {
    const signedIn = action.type === "login";
    return {
      outcome: "completed",
      snapshot: {
        status: signedIn ? "signed-in" : "signed-out",
        principal: signedIn ? { id: "packed-user", label: "Packed User", provider: "local" } : null,
        revision: snapshot.revision + 1,
        error: null,
      },
    };
  },
});
const unsubscribeAuth = auth.subscribe((snapshot) => authEvents.push(snapshot));
assert.equal(packedValue(await auth.dispatch({ type: "login", requestId: "login-1" }), "auth login").outcome, "completed");
assert.equal(auth.snapshot.status, "signed-in");
assert.equal(authEvents.length, 1);
assert.equal(packedValue(await auth.dispatch({ type: "logout" }), "auth logout").outcome, "completed");
assert.equal(auth.snapshot.status, "signed-out");
unsubscribeAuth();
auth.dispose();
packedFailure(await auth.dispatch({ type: "login" }), "auth after teardown");

const settingsError = () => ({
  ok: false,
  error: {
    code: "PACKED_SETTINGS_INVALID",
    message: "settings value is invalid",
    remedy: "provide a boolean compact setting",
    redacted: true,
  },
});
const settings = takeoverFacade.createSytuiSettingsSource({
  codec: {
    parse(value) {
      if (typeof value !== "object" || value === null || typeof value.compact !== "boolean") {
        return settingsError();
      }
      return { ok: true, value: Object.freeze({ compact: value.compact }) };
    },
  },
  initialValues: { compact: false },
});
const settingRevisions = [];
const unsubscribeSettings = settings.subscribe((snapshot) => settingRevisions.push(snapshot.revision));
assert.equal(packedValue(settings.setValues({ compact: true }), "settings update").values.compact, true);
packedFailure(settings.setValues({ compact: "invalid" }), "settings malformed input");
const settingsForm = takeoverFacade.createSytuiSettingsForm({
  fields: [{
    key: "compact",
    kind: "boolean",
    label: "compact",
    parse: (input) => ({ ok: true, value: input === "true" }),
  }],
  onSubmit: async () => undefined,
  source: settings,
});
assert.equal(packedValue(settingsForm.setField("compact", "false"), "settings form field").values.compact, false);
assert.equal(packedValue(await settingsForm.submit(), "settings form submit").outcome, "completed");
assert.deepEqual(settingRevisions, [1, 2]);
unsubscribeSettings();
settings.dispose();
packedFailure(settings.setValues({ compact: true }), "settings after teardown");

const externalEditor = takeoverFacade.createSytuiExternalEditorAdapter((request) => ({
  outcome: "completed",
  content: request.content + "\npacked edit",
}));
packedFailure(
  await externalEditor.handoff({
    requestId: "bad\nrequest",
    filePath: "/tmp/packed-draft.md",
    content: "draft",
    mode: "open",
  }),
  "external editor malformed request",
);
const editorReceipt = packedValue(
  await externalEditor.handoff({
    requestId: "packed-editor-1",
    filePath: "/tmp/packed-draft.md",
    content: "draft",
    maxBytes: 256,
    mode: "save",
  }),
  "external editor handoff",
);
assert.equal(editorReceipt.outcome, "completed");
assert.equal(editorReceipt.content, "draft\npacked edit");
const failingExternalEditor = takeoverFacade.createSytuiExternalEditorAdapter(() => ({
  outcome: "failed",
  error: new Error("token=packed-secret"),
}));
const editorFailure = packedValue(
  await failingExternalEditor.handoff({
    requestId: "packed-editor-failure",
    filePath: "/tmp/packed-draft.md",
    content: "draft",
    mode: "open",
  }),
  "external editor failure receipt",
);
assert.equal(editorFailure.outcome, "failed");
assert.equal(editorFailure.error?.message.includes("packed-secret"), false);

const rollbackEvents = [];
const rolledBack = packedValue(
  await takeoverFacade.runSytuiTransaction({
    action: "settings.save",
    transactionId: "packed-transaction-1",
    execute: () => {
      throw new Error("password=packed-secret");
    },
    rollback: (context) => rollbackEvents.push(context.failure.message),
  }),
  "rollback transaction",
);
assert.equal(rolledBack.outcome, "rolled-back");
assert.equal(rolledBack.rollback, "completed");
assert.equal(rolledBack.error?.message.includes("packed-secret"), false);
assert.equal(rollbackEvents.length, 1);
const recoveredTransaction = packedValue(
  await takeoverFacade.runSytuiTransaction({
    action: "settings.save",
    transactionId: "packed-transaction-2",
    execute: () => "recovered",
  }),
  "recovered transaction",
);
assert.equal(recoveredTransaction.value, "recovered");

const mediaSource = takeoverUi.createMediaSource({ mimeType: "image/png", data: "AAAA" });
const mediaHandoff = takeoverUi.createMediaCapabilityHandoff({
  capabilities: { images: true },
  acquire: (request) => ({
    id: "packed-media-1",
    protocol: request.protocol,
    release: () => {
      mediaReleaseCount += 1;
    },
  }),
});
let mediaReleaseCount = 0;
const mediaBounds = { columns: 8, rows: 3 };
const mediaLease = mediaHandoff.acquire(mediaSource, mediaBounds, "1");
assert.ok(mediaLease, "media host lease was not issued");
const nativeMedia = takeoverUi.Media({
  alt: "packed preview",
  bounds: mediaBounds,
  capabilities: mediaHandoff.capabilities,
  generation: "1",
  lease: mediaLease,
  source: mediaSource,
});
assert.equal(nativeMedia.children[0]?.kind, "custom-surface");
mediaLease.release();
assert.equal(mediaReleaseCount, 1);
const fallbackMedia = takeoverUi.Media({
  alt: "packed preview",
  bounds: mediaBounds,
  capabilities: mediaHandoff.capabilities,
  generation: "1",
  lease: mediaLease,
  source: mediaSource,
});
assert.equal(fallbackMedia.children[0]?.kind, "text");
const renderMediaLease = mediaHandoff.acquire(mediaSource, mediaBounds, "1");
assert.ok(renderMediaLease, "media render lease was not issued");

const inputController = new takeoverUi.TextInputController({ value: "draft" });
const transcriptController = new takeoverUi.TranscriptController({
  entries: [{ id: "transcript-1", content: "**packed transcript**", kind: "markdown", role: "assistant" }],
});
const streamController = new takeoverUi.AgentStreamController({
  entries: [{ id: "stream-1", kind: "assistant", status: "running", content: "streaming" }],
});
const approvalController = new takeoverUi.ApprovalQueueController({
  instanceTokenFactory: () => "packed-approval-token",
  pending: [{ id: "approval-1", title: "run tests", risk: "medium", tool: "shell" }],
});
const questionController = new takeoverUi.QuestionQueueController({
  instanceTokenFactory: () => "packed-question-token",
  pending: [{
    id: "question-1",
    title: "choose a plan",
    questions: [{
      question: "Which plan?",
      header: "Plan",
      options: [
        { label: "safe", description: "bounded" },
        { label: "fast", description: "quick" },
      ],
      custom: false,
    }],
  }],
});
class PackedInput {
  columns = 80;
  isRaw = false;
  isTTY = true;
  rows = 24;
  listeners = new Map();
  rawModes = [];
  on(event, listener) {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }
  removeListener(event, listener) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  pause() { return this; }
  resume() { return this; }
  setRawMode(enabled) {
    this.rawModes.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class PackedOutput {
  columns = 80;
  isTTY = true;
  rows = 24;
  listeners = new Map();
  writes = 0;
  on(event, listener) {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }
  removeListener(event, listener) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  write(_bytes) {
    this.writes += 1;
    return true;
  }
}

let lifecycleState = "ready";
let packedNotifications = [{ id: "notice-1", message: "packed notification", tone: "info" }];
let lastRenderedState = "";
const packedInput = new PackedInput();
const packedOutput = new PackedOutput();
const takeoverSource = takeoverFacade.createAppSource({
  initialState: lifecycleState,
  render: (state) => {
    lastRenderedState = state;
    return takeoverUi.Panel({
      label: "sypi packed takeover",
      children: [
        takeoverUi.Text({ text: "packed consumer " + state }),
        takeoverUi.Text({ text: "auth " + auth.snapshot.status + " compact " + String(settings.snapshot.values.compact) }),
        takeoverUi.Editor({ id: 1n, controller: inputController, label: "message" }),
        takeoverUi.Transcript({ controller: transcriptController }),
        takeoverUi.Markdown({ source: "**markdown**" }),
        takeoverUi.AgentStream({ controller: streamController }),
        takeoverUi.StructuredToolParts({ entries: [{ id: "tool-1", kind: "tool", status: "running", content: "shell", tool: "shell" }] }),
        takeoverUi.ApprovalQueue({ controller: approvalController }),
        takeoverUi.QuestionQueue({ controller: questionController, columns: 80 }),
        takeoverUi.ToastStack({ items: packedNotifications, columns: 80 }),
        takeoverUi.StatusState({ kind: "loading", label: "loading", message: "loading state" }),
        takeoverUi.FailureState({ label: "failure", message: state === "failed" ? "recoverable failure" : "no failure" }),
        takeoverUi.Media({
          alt: "packed preview",
          bounds: mediaBounds,
          source: mediaSource,
          capabilities: mediaHandoff.capabilities,
          generation: "1",
          lease: renderMediaLease,
        }),
      ],
    });
  },
});
const takeoverApp = takeoverFacade.createApp({
  advanced: {
    environment: {
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    },
    input: packedInput,
    interrupts: { enabled: false },
    output: packedOutput,
    rawMode: true,
  },
  inputBinding: { controller: inputController, nodeId: 1n },
  render: { defaultViewport: { columns: 80, rows: 24 } },
  source: takeoverSource,
});
const startedTakeover = await takeoverApp.start();
assert.equal(startedTakeover.state, "active");
assert.equal(startedTakeover.framesWritten, 1);
assert.ok(packedOutput.writes > 0, "packed takeover emitted no frame");
const initialArtifacts = takeoverApp.interaction.artifacts;
assert.ok(initialArtifacts?.accessibility.nodes.some((node) => node.name === "sypi packed takeover"));
assert.equal(packedValue(transcriptController.append({ id: "transcript-2", content: "ready", role: "system" }), "transcript state").entries.length, 2);
assert.equal(packedValue(streamController.update("stream-1", { status: "completed" }), "agent stream state").activeId, null);
const approvalToken = approvalController.snapshot.pending[0]?.instanceToken;
assert.equal(packedValue(approvalController.approve("approval-1", approvalToken), "approval state").pending.length, 0);
const questionToken = questionController.snapshot.pending[0]?.instanceToken;
assert.equal(packedValue(questionController.reply("question-1", questionToken, [["safe"]]), "question state").pending.length, 0);
assert.equal(packedValue(inputController.dispatch({ kind: "command", commandId: "input.insert", text: " + state" }), "editor state").snapshot.value, "draft + state");
await takeoverApp.invalidate();
const textInput = await takeoverApp.interaction.dispatchAsync({ routeGeneration: "1", text: "!", type: "text" });
assert.equal(textInput.ok, true);
assert.equal(textInput.value.handled, true);
await takeoverApp.whenIdle();
assert.equal(inputController.snapshot.value, "draft + state!");
const resizeInput = await takeoverApp.interaction.dispatchAsync({ columns: 40, rows: 16, routeGeneration: "1", type: "resize" });
assert.equal(resizeInput.ok, true);
assert.equal(takeoverApp.interaction.snapshot.viewport?.columns, 40);
lifecycleState = "failed";
takeoverSource.setState(lifecycleState);
await takeoverApp.invalidate();
assert.equal(lastRenderedState, "failed");
lifecycleState = "recovered";
packedNotifications = [];
takeoverSource.setState(lifecycleState);
await takeoverApp.invalidate();
assert.equal(lastRenderedState, "recovered");
assert.equal(takeoverApp.snapshot.state, "active");
const takeoverClose = await takeoverApp.close();
assert.equal(takeoverClose.outcome, "closed");
assert.equal(takeoverApp.snapshot.state, "closed");
assert.deepEqual(packedInput.rawModes, [true, false]);
renderMediaLease.release();
assert.equal(mediaReleaseCount, 2);
mediaHandoff.dispose();
assert.equal(inputController.dispose().ok, true);
assert.equal(inputController.dispatch({ kind: "command", commandId: "input.insert", text: "late" }).ok, false);

const recoveryInput = new PackedInput();
const recoveryOutput = new PackedOutput();
const recoverySource = takeoverFacade.createAppSource({
  initialState: "recovered",
  render: (state) => takeoverUi.Text({ text: state }),
});
const recoveryApp = takeoverFacade.createApp({
  advanced: {
    environment: { inputIsTTY: true, outputIsTTY: true, platform: "linux", rawModeAvailable: true, term: "xterm-256color" },
    input: recoveryInput,
    interrupts: { enabled: false },
    output: recoveryOutput,
    rawMode: true,
  },
  source: recoverySource,
});
assert.equal((await recoveryApp.start()).state, "active");
assert.equal((await recoveryApp.close()).outcome, "closed");
assert.equal(recoveryApp.snapshot.state, "closed");

assert.equal(approvalController.dispose().ok, true);
assert.equal(questionController.dispose().ok, true);
assert.equal(streamController.dispose().ok, true);
assert.equal(transcriptController.dispose().ok, true);
process.stdout.write("sytui-pack: production-shaped takeover lifecycle verified\n");
`;

function takeoverContractCheckFor(target) {
  return target.manifest.name === "sytui" ? PACKED_TAKEOVER_CONTRACT : "";
}

function packedTypeExample(name) {
  if (name === "sytui") {
    return `
import {
  createApp,
  createAppSource,
  createControllerSource,
  createThemeProvider,
  defineTheme,
  glyph,
  token,
  type SytuiActionHandlers,
  type UIActionContext,
} from "sytui";
import { createActionBinding, ListController, Text } from "sytui/ui";
import { generateSytuiStarter } from "sytui/starter";

const theme = defineTheme({
  id: "packed-example",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: glyph("◆", "+") },
});
const provider = createThemeProvider(theme);
const accent = provider.token("accent");
const marker = provider.glyph("marker");
const semanticAccent = token("accent");
const list = new ListController({ items: [{ id: "ready", label: "ready" }] });
const source = createControllerSource({
  source: createAppSource({
    initialState: 0,
    render: (count) => Text({ text: String(count) + " " + accent + " " + marker + " " + semanticAccent }),
  }),
  controllers: { list },
});
const binding = createActionBinding({ commandId: "list.activate", title: "activate list item" });
const actions: SytuiActionHandlers = {
  "list.activate": (context: UIActionContext): void => {
    void context;
  },
};
const app = createApp({ source, actions, theme });
const starter = generateSytuiStarter;
void app;
void binding;
void starter;
`;
  }
  if (name === "@sytui/controllers") {
    return `
import {
  ControllerSet,
  ListController,
  TextInputController,
} from "@sytui/controllers";

const list = new ListController({ items: [{ id: "ready", label: "ready" }] });
const set = new ControllerSet({ list });
const input = new TextInputController({ maxLength: 64 });
void set;
void input;
`;
  }
  if (name === "@sytui/testing") {
    return `
import { captureFrameText, testRender } from ${JSON.stringify("@sytui/testing")};
import { Text } from "@sytui/ui";

const renderer = testRender(Text({ text: "ready" }));
const frameText = captureFrameText(renderer.output.frame);
const keyboard = renderer.user.keyboard("Enter");
renderer.dispose();
void frameText;
void keyboard;
`;
  }
  return "";
}

function writeConsumer(directory, tarballs, target) {
  const directNames = [target.manifest.name];
  const dependencies = Object.fromEntries(
    directNames.map((name) => {
      const tarball = tarballs.get(name);
      if (tarball === undefined) throw new Error(`missing packed tarball for ${name}`);
      return [name, `file:${tarball}`];
    }),
  );
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-clean-consumer",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies,
        ...(target.manifest.name === "@sytui/react"
          ? { devDependencies: { "@types/react": "19.2.18" } }
          : {}),
      },
      null,
      2,
    )}\n`,
  );
  const names = JSON.stringify([target.manifest.name]);
  const publicImports = JSON.stringify(publicImportEntries(target.manifest.name, target.manifest));
  const customThemeCheck =
    target.manifest.name === "sytui"
      ? `
const facade = await import(packageNames[0]);
const { jsx, jsxs } = await import([packageNames[0], "jsx-runtime"].join("/"));
const theme = facade.defineTheme({
  id: "packed-facade-theme",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: { accent: "cyan" },
  glyphs: { marker: facade.glyph("◆", "+") },
});
const provider = facade.createThemeProvider(theme);
assert.equal(Object.isFrozen(theme), true);
assert.equal(provider.token("accent"), "accent");
assert.equal(provider.glyph("marker"), "marker");
const compiled = provider.compile({
  style: { paint: { foreground: provider.token("accent") } },
});
assert.equal(compiled.ok, true);
assert.equal(compiled.value.style.paint.foreground, "cyan");
const resolvedTheme = provider.resolve({ ascii: true });
assert.equal(resolvedTheme.ok, true);
assert.equal(resolvedTheme.value.glyphs.marker.ascii, "+");
const stateRoot = facade.createSytuiRenderRoot();
const stateContext = {
  events: [],
  interaction: { focusedNodeId: null, terminalFocused: true, viewport: { columns: 32, rows: 4 } },
  previousFrame: null,
  reason: "initial",
};
const initialStateElement = jsxs("view", {
  id: 10n,
  className: "bg-surface focus-within:bg-focus",
  children: [
    jsx("text", {
      id: 11n,
      className: "fg-text focus:fg-danger",
      text: "focused",
      style: { interaction: { focusable: true } },
    }),
    jsx("text", {
      id: 12n,
      className: "fg-text selected:fg-success active:fg-warning",
      semantics: { role: "button", state: { selected: true } },
      text: "selected",
    }),
    jsx("text", {
      id: 13n,
      className: "fg-text disabled:fg-muted",
      semantics: { role: "button", state: { disabled: true } },
      text: "disabled",
    }),
  ],
});
const initialStateFrame = stateRoot(initialStateElement, stateContext);
initialStateFrame.onCommit?.();
const nextStateElement = jsxs("view", {
  id: 10n,
  className: "bg-surface focus-within:bg-focus",
  children: [
    jsx("text", {
      id: 11n,
      className: "fg-text focus:fg-danger",
      text: "focused",
      style: { interaction: { focusable: true } },
    }),
    jsx("text", {
      id: 12n,
      className: "fg-text selected:fg-success active:fg-warning",
      text: "selected",
    }),
    jsx("text", { id: 13n, className: "fg-text disabled:fg-muted", text: "disabled" }),
  ],
});
const nextStateFrame = stateRoot(nextStateElement, {
  ...stateContext,
  interaction: { ...stateContext.interaction, focusedNodeId: 11n },
  events: [
    {
      command: null,
      event: {
        action: "press",
        button: "primary",
        column: 1,
        delta: 0,
        modifiers: [],
        row: 0,
        routeGeneration: "1",
        type: "mouse",
      },
      handled: true,
      keyboard: null,
      pointer: null,
      route: "pointer",
      targetId: 12n,
      terminalFocused: true,
      viewport: { columns: 32, rows: 4 },
    },
  ],
});
assert.ok(nextStateFrame.frame.styles.some((style) => style.foreground === "red"));
assert.ok(nextStateFrame.frame.styles.some((style) => style.background === "yellow"));
assert.ok(nextStateFrame.frame.styles.some((style) => style.foreground === "yellow"));
assert.ok(nextStateFrame.frame.styles.some((style) => style.foreground === "cyan"));
`
      : "";
  writeFileSync(
    join(directory, "verify.mjs"),
    `import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const packageNames = ${names};
const consumerRoot = realpathSync(dirname(fileURLToPath(import.meta.url)));
const nodeModulesRoot = realpathSync(join(consumerRoot, "node_modules"));
const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
const publicImports = ${publicImports};
for (const packageName of packageNames) {
  const module = await import(packageName);
  assert.ok(Object.keys(module).length > 0, \`empty public root: \${packageName}\`);
  const resolved = await import.meta.resolve(packageName);
  assert.ok(resolved.startsWith(nodeModulesUrl), \`workspace resolution for \${packageName}: \${resolved}\`);
  const physicalPath = realpathSync(fileURLToPath(resolved));
  assert.ok(
    physicalPath.startsWith(nodeModulesRoot + sep),
    \`workspace resolution for \${packageName}: \${physicalPath}\`,
  );
  for (const privatePath of ["src/index.js", "dist/index.js", "private"]) {
    await assert.rejects(
      import(packageName + "/" + privatePath),
      (error) => error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED",
    );
  }
}
for (const { kind, specifier } of publicImports) {
  const resolved = await import.meta.resolve(specifier);
  if (kind === "module") {
    const module = await import(specifier);
    assert.ok(Object.keys(module).length > 0, \`empty public export: \${specifier}\`);
  }
  assert.ok(resolved.includes("/node_modules/"), \`workspace resolution for \${specifier}: \${resolved}\`);
}
${customThemeCheck}
${takeoverContractCheckFor(target)}
process.stdout.write(\`sytui-pack: \${packageNames.length} clean consumer roots verified\\n\`);
`,
  );
  const moduleImports = publicImportEntries(target.manifest.name, target.manifest).filter(
    ({ kind }) => kind === "module",
  );
  const typeImports = moduleImports.map(
    ({ specifier }, index) =>
      `import type * as PublicExport${String(index)} from ${JSON.stringify(specifier)};`,
  );
  const typeSurface = moduleImports.map((_, index) => `typeof PublicExport${String(index)}`);
  const typeExample = packedTypeExample(target.manifest.name);
  writeFileSync(
    join(directory, "verify.ts"),
    `${typeImports.join("\n")}\n\ntype PackedPublicSurface = [${typeSurface.join(", ")}];\nexport type { PackedPublicSurface };\n${typeExample}`,
  );
  writeFileSync(
    join(directory, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          exactOptionalPropertyTypes: true,
          forceConsistentCasingInFileNames: true,
          lib: ["ES2024", "DOM", "DOM.Iterable"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
          noImplicitOverride: true,
          noUncheckedIndexedAccess: true,
          strict: true,
          target: "ES2024",
          types: [],
        },
        include: ["verify.ts"],
      },
      null,
      2,
    )}\n`,
  );
}

function runTypeConsumer(directory, environment, name) {
  if (!existsSync(TYPESCRIPT_CLI)) throw new Error(`missing TypeScript compiler for ${name}`);
  runCommand(
    process.execPath,
    [TYPESCRIPT_CLI, "--project", "tsconfig.json", "--pretty", "false"],
    { cwd: directory, env: environment, label: `typechecking ${name} consumer` },
  );
}

function resolveTargetDirectory(packageDirectory) {
  const requested = packageDirectory ?? process.env.npm_package_json ?? process.cwd();
  const resolved = resolve(requested);
  return basename(resolved) === "package.json" ? dirname(resolved) : resolved;
}

export function runPackCheck(packageDirectory) {
  const targetDirectory = resolveTargetDirectory(packageDirectory);
  const entries = packageEntries();
  const target = [...entries.values()].find(
    (entry) => resolve(entry.directory) === targetDirectory,
  );
  if (target === undefined) throw new Error(`not an R1 SyTUI package: ${targetDirectory}`);
  const buildOrder = packageClosure(target, entries);
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-"));
  const cacheDirectory = join(temporaryDirectory, "npm-cache");
  const packsDirectory = join(temporaryDirectory, "packs");
  const consumerDirectory = join(temporaryDirectory, "consumer");
  mkdirSync(cacheDirectory, { recursive: true });
  mkdirSync(packsDirectory, { recursive: true });
  mkdirSync(consumerDirectory, { recursive: true });
  const environment = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
  };
  const tarballs = new Map();
  const packedManifests = new Map();
  let registryServer;
  try {
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      buildPackage(entry, environment);
    }
    for (const name of buildOrder) {
      const entry = entries.get(name);
      if (entry === undefined) throw new Error(`missing package metadata for ${name}`);
      const tarball = packPackage(entry, packsDirectory, environment);
      tarballs.set(name, tarball);
      packedManifests.set(name, packedMetadata(tarball, name, environment));
    }
    const registry = startLocalRegistry(temporaryDirectory, tarballs, entries);
    for (const [name, directory] of registry.externalPacks) {
      const externalEntry = readManifest(directory);
      const tarball = packPackage(externalEntry, packsDirectory, environment, false);
      addPackedExternalPackage(registry, name, tarball, externalEntry.manifest);
    }
    registryServer = launchLocalRegistry(registry);
    const installEnvironment = {
      ...environment,
      npm_config_offline: "false",
      npm_config_registry: registryServer.url,
    };
    writeConsumer(consumerDirectory, tarballs, target);
    runCommand(
      NPM_COMMAND,
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        `--registry=${registryServer.url}`,
        "--loglevel=error",
      ],
      {
        cwd: consumerDirectory,
        env: installEnvironment,
        label: `installing ${target.manifest.name} consumer`,
      },
    );
    assertInstalledRuntimeGraph(
      consumerDirectory,
      target.manifest.name,
      buildOrder,
      packedManifests,
    );
    const output = runCommand(process.execPath, ["verify.mjs"], {
      cwd: consumerDirectory,
      env: installEnvironment,
      label: `running ${target.manifest.name} consumer`,
    });
    process.stdout.write(output);
    runTypeConsumer(consumerDirectory, installEnvironment, target.manifest.name);
  } finally {
    registryServer?.stop();
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runPackCheck(process.argv[2]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-pack: ${message}\n`);
    process.exitCode = 1;
  }
}
