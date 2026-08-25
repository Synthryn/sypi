import { sameJson } from "./release-candidate-pack-support.mjs";

export const REQUIRED_CONSUMER_ADAPTER_COVERAGE = Object.freeze([
  "auth",
  "settings",
  "extensions",
  "external-editor",
  "rollback",
]);

const REQUIRED_ADAPTER_EVENTS = Object.freeze({
  auth: Object.freeze([
    "malformed-rejected",
    "handler-unavailable",
    "cancelled",
    "disposed",
    "redacted-failure",
  ]),
  settings: Object.freeze([
    "malformed-rejected",
    "submit-unavailable",
    "disposed",
    "redacted-failure",
  ]),
  extensions: Object.freeze([
    "malformed-rejected",
    "capability-unavailable",
    "closed",
    "redacted-failure",
  ]),
  "external-editor": Object.freeze([
    "malformed-rejected",
    "failed-bridge",
    "cancelled",
    "disposed",
    "redacted-failure",
  ]),
  rollback: Object.freeze([
    "malformed-rejected",
    "rollback-unavailable",
    "settled",
    "redacted-failure",
  ]),
});

export function validateAdapterTakeoverEvidence(takeover) {
  if (!sameJson(takeover.adapterCoverage, REQUIRED_CONSUMER_ADAPTER_COVERAGE)) {
    throw new Error("release candidate consumer adapter coverage is incomplete");
  }
  const adapters = takeover.adapters;
  if (adapters === null || typeof adapters !== "object") {
    throw new Error("release candidate consumer adapter evidence is missing");
  }
  for (const surface of REQUIRED_CONSUMER_ADAPTER_COVERAGE) {
    if (!sameJson(adapters[surface]?.events, REQUIRED_ADAPTER_EVENTS[surface])) {
      throw new Error(`release candidate consumer ${surface} adapter evidence is incomplete`);
    }
  }
}

export function consumerAdapterHarnessSource() {
  return `  const noSecret = (value) => !JSON.stringify(value).includes("super-secret");
  const resultCode = (result) => result.ok ? null : result.error.code;
  const simpleSettingsCodec = { parse: (value) => {
    if (value === null || typeof value !== "object" || typeof value.value !== "string") {
      return { ok: false, error: { code: "SYTUI_SETTINGS_INVALID", message: "settings value is invalid", remedy: "provide a string setting", redacted: true } };
    }
    return { ok: true, value: { value: value.value } };
  } };

  const authController = new AbortController();
  let authSignal;
  const auth = facade.createSytuiAuthAdapter({ onAction: async (_action, _snapshot, context) => {
    authSignal = context?.signal;
    await new Promise((resolve) => authSignal?.addEventListener("abort", resolve, { once: true }));
    return { outcome: "completed" };
  } });
  const authMalformed = await auth.dispatch({ type: "unsupported" });
  const authUnavailable = await facade.createSytuiAuthAdapter().dispatch({ type: "login" });
  const authPending = auth.dispatch({ type: "login" }, { signal: authController.signal });
  while (authSignal === undefined) await new Promise((resolve) => setImmediate(resolve));
  authController.abort();
  const authCancelled = await authPending;
  auth.dispose();
  const authDisposed = await auth.dispatch({ type: "login" });
  const authFailed = await facade.createSytuiAuthAdapter({ onAction: () => { throw new Error("password=super-secret"); } }).dispatch({ type: "login" });
  assert.equal(resultCode(authMalformed), "SYTUI_ADAPTER_INPUT_INVALID", "packed auth malformed input was accepted");
  assert.equal(resultCode(authUnavailable), "SYTUI_AUTH_HANDLER_UNAVAILABLE", "packed auth capability refusal changed");
  assert.equal(authCancelled.ok && authCancelled.value.outcome, "cancelled", "packed auth cancellation was not observed");
  assert.equal(resultCode(authDisposed), "SYTUI_AUTH_ADAPTER_CLOSED", "packed auth teardown was not observed");
  assert.equal(resultCode(authFailed), "SYTUI_AUTH_ACTION_FAILED", "packed auth failure receipt changed");
  assert.equal(authFailed.ok || noSecret(authFailed.error), true, "packed auth failure leaked a secret");

  const settings = facade.createSytuiSettingsSource({ codec: simpleSettingsCodec, initialValues: { value: "ready" } });
  const settingsMalformed = settings.setValues({ value: 7 });
  const settingsForm = facade.createSytuiSettingsForm({ fields: [{ key: "value", kind: "text", label: "value", parse: (value) => ({ ok: true, value }) }], source: settings });
  const settingsUnavailable = await settingsForm.submit();
  const unsubscribe = settings.subscribe(() => { throw new Error("unused listener"); });
  unsubscribe();
  settings.dispose();
  const settingsDisposed = settings.setValues({ value: "closed" });
  const failingSettings = facade.createSytuiSettingsSource({ codec: simpleSettingsCodec, initialValues: { value: "ready" } });
  const failingForm = facade.createSytuiSettingsForm({ fields: [{ key: "value", kind: "text", label: "value", parse: (value) => ({ ok: true, value }) }], onSubmit: () => { throw new Error("password=super-secret"); }, source: failingSettings });
  const settingsFailed = await failingForm.submit();
  assert.equal(resultCode(settingsMalformed), "SYTUI_SETTINGS_INVALID", "packed settings malformed input was accepted");
  assert.equal(resultCode(settingsUnavailable), "SYTUI_SETTINGS_SUBMIT_UNAVAILABLE", "packed settings unavailable submit changed");
  assert.equal(resultCode(settingsDisposed), "SYTUI_SETTINGS_SOURCE_CLOSED", "packed settings teardown was not observed");
  assert.equal(settingsFailed.ok && settingsFailed.value.outcome, "failed", "packed settings failure receipt changed");
  assert.equal(settingsFailed.ok && noSecret(settingsFailed.value.error), true, "packed settings failure leaked a secret");

  const extensionProfile = { profileId: "packed.component:0.1", revision: "0.1", memoryBytes: 4096, stackBytes: 1024, executionMicros: 1000, hostCallMicros: 500, messageBytes: 4096, sceneNodes: 8, sceneDepth: 8, pendingTasks: 2, eventsPerSecond: 8, outputBytes: 100000, terminalOperations: 0, writeBoundaries: 0, persistentStateBytes: 0, restartsPerMinute: 2 };
  const extensionManifest = { manifestRevision: "0.1", packageId: "packed.component", artifactVersion: "1.0.0", artifactDigest: "a".repeat(64), contractId: "sytui.core", contractRevision: SYTUI_CORE_REVISION, semanticHash: "b".repeat(64), extensionApi: extensionSdk.SYTUI_EXTENSION_API_RANGE, contributionId: "packed.surface", installationId: "packed.install", instanceId: "packed.instance", displayName: "Packed component", extensionClass: "component", imports: [], capabilityRequests: [], resourceProfile: extensionProfile, stateSchemaRevision: "0", platforms: ["universal"], licenseExpression: "MIT", publisher: { name: "Packed", source: "https://example.test" }, provenanceDigest: null };
  const extensionPolicy = { importAllowlist: [], supportedCapabilities: [], applicationCapabilities: [], userCapabilities: [], resourceLimits: extensionProfile, extensionApiVersion: extensionSdk.SYTUI_EXTENSION_API_VERSION };
  const extensionRuntime = { start: () => Promise.resolve({ kind: "ready", memoryBytes: 1, imports: [] }), turn: () => Promise.resolve({ kind: "trap", trapCode: "unused" }), stop: () => Promise.resolve(undefined), forceDispose: () => undefined };
  const extensionExecutionGate = { run: async (_limit, operation) => ({ kind: "completed", value: await operation() }) };
  const extensionMalformed = facade.createSytuiExtensionAdapter({ manifest: null, policy: null, runner: extensionRuntime, executionGate: extensionExecutionGate });
  const extensionUnavailable = facade.createSytuiExtensionAdapter({ manifest: { ...extensionManifest, capabilityRequests: [{ capability: "task.timer", required: true, scope: "instance" }] }, policy: extensionPolicy, runner: extensionRuntime, executionGate: extensionExecutionGate });
  const extensionAdapter = facade.createSytuiExtensionAdapter({ manifest: extensionManifest, policy: extensionPolicy, runner: extensionRuntime, executionGate: extensionExecutionGate });
  assert.equal(resultCode(extensionMalformed), "SYTUI_COMPONENT_INVALID_INPUT", "packed extension malformed input was accepted");
  assert.equal(resultCode(extensionUnavailable), "SYTUI_COMPONENT_CAPABILITY_DENIED", "packed extension capability error code changed");
  assert.equal(extensionUnavailable.ok ? null : extensionUnavailable.error.class, "unavailable-capability", "packed extension capability refusal changed");
  assert.equal(extensionAdapter.ok, true, "packed extension adapter was not admitted");
  const extensionStarted = extensionAdapter.ok ? await extensionAdapter.value.start() : { ok: false, error: { redacted: true } };
  assert.equal(extensionStarted.ok, true, "packed extension startup was not observed");
  const extensionClosed = extensionAdapter.ok ? await extensionAdapter.value.close() : { ok: false, error: { redacted: true } };
  assert.equal(extensionClosed.ok && extensionAdapter.ok && extensionAdapter.value.snapshot.phase, "closed", "packed extension teardown was not observed");
  const extensionLateDispatch = extensionAdapter.ok ? await extensionAdapter.value.dispatch({ instanceId: "packed.instance", generation: "1", expectedRevision: null, payload: { command: "late" } }) : { ok: false, error: { redacted: true } };
  assert.equal(extensionLateDispatch.ok ? null : extensionLateDispatch.error.code, "SYTUI_EXTENSION_ADAPTER_CLOSED", "packed extension close did not refuse late dispatch");
  assert.equal(extensionUnavailable.ok || extensionUnavailable.error.redacted, true, "packed extension refusal was not redacted");

  const editor = facade.createSytuiExternalEditorAdapter(async (_request, context) => {
    await new Promise((resolve) => {
      if (context.signal.aborted) resolve();
      else context.signal.addEventListener("abort", resolve, { once: true });
    });
    return { outcome: "completed", content: "late" };
  });
  const editorMalformed = await editor.handoff({ requestId: "bad\\nrequest", filePath: "/tmp/draft.md", content: "draft", mode: "save" });
  const editorController = new AbortController();
  const editorPending = editor.handoff({ requestId: "editor-cancel", filePath: "/tmp/draft.md", content: "draft", mode: "save" }, { signal: editorController.signal });
  editorController.abort();
  const editorCancelled = await editorPending;
  editor.dispose();
  const editorDisposed = await editor.handoff({ requestId: "editor-closed", filePath: "/tmp/draft.md", content: "draft", mode: "save" });
  const editorFailed = await facade.createSytuiExternalEditorAdapter(async () => { throw new Error("password=super-secret"); }).handoff({ requestId: "editor-failed", filePath: "/tmp/draft.md", content: "draft", mode: "save" });
  assert.equal(resultCode(editorMalformed), "SYTUI_EDITOR_REQUEST_INVALID", "packed editor malformed input was accepted");
  assert.equal(editorCancelled.ok && editorCancelled.value.outcome, "cancelled", "packed editor cancellation was not observed");
  assert.equal(resultCode(editorDisposed), "SYTUI_EDITOR_ADAPTER_CLOSED", "packed editor teardown was not observed");
  assert.equal(resultCode(editorFailed), "SYTUI_EDITOR_HANDOFF_FAILED", "packed editor bridge failure changed");
  assert.equal(editorFailed.ok || noSecret(editorFailed.error), true, "packed editor failure leaked a secret");

  const rollbackMalformed = await facade.runSytuiTransaction({ action: "bad\\n action", transactionId: "rollback-1", execute: () => "unused" });
  const rollbackUnavailable = await facade.runSytuiTransaction({ action: "settings.save", transactionId: "rollback-2", execute: () => { throw new Error("password=super-secret"); } });
  const rollbackFailed = await facade.runSytuiTransaction({ action: "settings.save", transactionId: "rollback-3", execute: () => { throw new Error("password=super-secret"); }, rollback: () => { throw new Error("secret=super-secret"); } });
  assert.equal(resultCode(rollbackMalformed), "SYTUI_TRANSACTION_INPUT_INVALID", "packed rollback malformed input was accepted");
  assert.equal(rollbackUnavailable.ok && rollbackUnavailable.value.rollback, "unavailable", "packed rollback unavailable capability changed");
  assert.equal(rollbackUnavailable.ok || noSecret(rollbackUnavailable.value.error), true, "packed rollback failure leaked a secret");
  assert.equal(rollbackFailed.ok && rollbackFailed.value.rollback, "failed", "packed rollback settlement changed");
  assert.equal(rollbackFailed.ok || noSecret(rollbackFailed.value.error) && noSecret(rollbackFailed.value.rollbackError), true, "packed rollback failure leaked a secret");

  takeoverAdapterCoverage = ${JSON.stringify(REQUIRED_CONSUMER_ADAPTER_COVERAGE)};
  takeoverAdapterEvidence = {
    auth: { events: ${JSON.stringify(REQUIRED_ADAPTER_EVENTS.auth)} },
    settings: { events: ${JSON.stringify(REQUIRED_ADAPTER_EVENTS.settings)} },
    extensions: { events: ${JSON.stringify(REQUIRED_ADAPTER_EVENTS.extensions)} },
    "external-editor": { events: ${JSON.stringify(REQUIRED_ADAPTER_EVENTS["external-editor"])} },
    rollback: { events: ${JSON.stringify(REQUIRED_ADAPTER_EVENTS.rollback)} },
  };

`;
}
