import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { canonicalizeContractValue } from "../src/canonical.ts";
import { normalizeJsonValue, parseJsonStrict, serializeCanonicalJson } from "../src/json.ts";
import { SCHEMA_DOCUMENTS, SCHEMA_ENTRYPOINTS } from "../src/schema-documents.ts";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const checkedOutputRoot = resolve(repositoryRoot, "spec/sytui");
const mode = process.argv[2] ?? "--write";
if (mode !== "--write" && mode !== "--check") {
  throw new Error("use --write to regenerate artifacts or --check to verify them");
}
const temporaryOutputRoot =
  mode === "--check" ? mkdtempSync(resolve(tmpdir(), "sytui-contract-artifacts-")) : null;
const outputRoot = temporaryOutputRoot ?? checkedOutputRoot;
const schemaRoot = resolve(outputRoot, "schemas");
const shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const shaC = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

function resourceProfile() {
  return {
    profileId: "default",
    revision: "0.1",
    memoryBytes: 67108864,
    stackBytes: 1048576,
    executionMicros: 100000,
    hostCallMicros: 10000,
    messageBytes: 1048576,
    sceneNodes: 4096,
    sceneDepth: 128,
    pendingTasks: 32,
    eventsPerSecond: 1000,
    outputBytes: 1048576,
    terminalOperations: 4096,
    writeBoundaries: 65536,
    persistentStateBytes: 0,
    restartsPerMinute: 3,
  };
}

function contractManifest() {
  const parsed = parseJsonStrict(readFileSync(resolve(checkedOutputRoot, "manifest.json"), "utf8"));
  if (!parsed.ok) throw new Error(`contract manifest parse failed: ${parsed.error.code}`);
  if (parsed.value === null || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    throw new Error("contract manifest root must be an object");
  }
  return parsed.value;
}

function routeEvidence() {
  return {
    routeId: "direct-test-route",
    routeGeneration: "1",
    observedAt: "10",
    topology: [
      {
        kind: "terminal",
        name: "memory-terminal",
        version: "0.1",
        configurationHash: shaA,
      },
    ],
  };
}

function capabilitySnapshot() {
  return {
    routeGeneration: "1",
    evidence: [
      {
        feature: "mouse",
        state: "observed",
        source: "route-observation",
        routeGeneration: "1",
        recognition: "confirmed",
        conflict: false,
      },
    ],
  };
}

function style() {
  return {
    layout: {
      direction: "column",
      width: { kind: "auto" },
      height: { kind: "auto" },
      gap: 0,
      padding: 0,
      overflow: "visible",
    },
    paint: { foreground: "text", background: "canvas", emphasis: [] },
    interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
  };
}

function semantic(role, name, relationships = [], checked = null) {
  return {
    role,
    name,
    description: null,
    value: null,
    state: { checked, disabled: false, expanded: null, selected: false },
    relationships,
    live: "off",
    sensitive: false,
  };
}

function sceneSnapshot() {
  return {
    spec: { contractId: "sytui.core", revision: "0.8" },
    sessionGeneration: "1",
    baseRevision: null,
    revision: "1",
    surfaces: [
      {
        id: "1",
        kind: "fullscreen",
        columns: 80,
        rows: 24,
        ownership: "entire-viewport",
      },
      { id: "2", kind: "virtual", columns: 40, rows: 10, ownership: "owned-region" },
    ],
    roots: [
      { surfaceId: "1", nodeId: "1" },
      { surfaceId: "2", nodeId: "5" },
    ],
    nodes: [
      {
        id: "1",
        kind: "View",
        children: ["2", "3"],
        props: { kind: "view", label: "main" },
        style: style(),
        semantics: semantic("application", "example application"),
        bindings: [],
        portalTarget: null,
      },
      {
        id: "2",
        kind: "Text",
        children: [],
        props: { kind: "text", text: "[x] Use cache", selectable: false },
        style: style(),
        semantics: semantic("checkbox", "Use cache", ["4"], true),
        bindings: [
          {
            actionId: "10",
            commandId: "cache.toggle",
            title: "toggle Use cache",
            disabled: false,
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
        portalTarget: null,
      },
      {
        id: "3",
        kind: "Portal",
        children: ["4"],
        props: { kind: "portal" },
        style: style(),
        semantics: null,
        bindings: [],
        portalTarget: "2",
      },
      {
        id: "4",
        kind: "Overlay",
        children: [],
        props: { kind: "overlay", layer: "modal" },
        style: style(),
        semantics: semantic("dialog", "Example dialog"),
        bindings: [],
        portalTarget: null,
      },
      {
        id: "5",
        kind: "View",
        children: [],
        props: { kind: "view", label: "overlay surface" },
        style: style(),
        semantics: semantic("region", "Overlay surface"),
        bindings: [],
        portalTarget: null,
      },
    ],
  };
}

function semanticSnapshot() {
  return {
    spec: { contractId: "events", revision: "0.4" },
    sessionGeneration: "1",
    revision: "1",
    focusedNodeId: "1",
    selectedNodeIds: [],
    nodes: [
      {
        id: "1",
        parentId: null,
        semantics: semantic("button", "Open"),
        actionIds: ["10"],
      },
    ],
    trace: [
      { kind: "keyboard", sequence: "1", targetId: "1", key: "Enter", modifiers: [] },
      {
        kind: "action",
        sequence: "2",
        targetId: "1",
        actionId: "10",
        commandId: "dialog.open",
        inputRoute: "keyboard",
        outcome: "completed",
      },
      { kind: "pointer", sequence: "3", targetId: "1", gesture: "activate", column: 2, row: 1 },
      {
        kind: "action",
        sequence: "4",
        targetId: "1",
        actionId: "10",
        commandId: "dialog.open",
        inputRoute: "pointer",
        outcome: "completed",
      },
    ],
  };
}

function cellFrame() {
  return {
    spec: { contractId: "CellFrame", revision: "0.2" },
    frameId: "1",
    sceneRevision: "1",
    columns: 4,
    rows: 1,
    unicodeProfileHash: shaA,
    themeProfileHash: shaB,
    cursor: { column: 3, row: 0, visible: true, shape: "block" },
    styles: [{ id: "1", foreground: "text", background: "canvas", attributes: [] }],
    links: [],
    spans: [
      {
        id: "1",
        row: 0,
        startColumn: 0,
        width: 2,
        text: "\u754c",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 0,
        sourceEnd: 1,
      },
      {
        id: "2",
        row: 0,
        startColumn: 3,
        width: 1,
        text: "!",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 1,
        sourceEnd: 2,
      },
    ],
    cells: [
      { kind: "head", spanId: "1" },
      { kind: "continuation", spanId: "1", headOffset: 1 },
      { kind: "empty", styleId: "1", linkId: null },
      { kind: "head", spanId: "2" },
    ],
    frameHash: shaC,
  };
}

function terminalTransaction() {
  return {
    spec: { contractId: "TerminalTransaction", revision: "0.2" },
    transactionId: "1",
    baselineFrameId: null,
    targetFrameId: "1",
    routeEvidence: routeEvidence(),
    capabilitySnapshot: capabilitySnapshot(),
    resourceProfile: resourceProfile(),
    modeEpoch: "1",
    operations: [
      { kind: "cursor", column: 0, row: 0 },
      { kind: "text", text: "Hi" },
    ],
    encodedBase64: "SGk=",
    writeBoundaries: [1, 2],
    acceptedByteOffset: 2,
    writerState: "writerAccepted",
    recoveryState: "none",
    modeLeases: [
      { mode: "raw", count: 1, priorState: "disabled", targetState: "enabled", state: "acquired" },
    ],
    outcome: "completed",
  };
}

function accessibilitySnapshot() {
  return {
    spec: { contractId: "accessibility", revision: "0.4" },
    sessionGeneration: "1",
    revision: "1",
    focusedNodeId: "1",
    nodes: [
      {
        id: "1",
        parentId: null,
        role: "checkbox",
        name: "Use cache",
        description: null,
        value: null,
        state: { checked: true, disabled: false, expanded: null, selected: false },
        relationships: [],
        actions: ["activate", "focus"],
        textRange: null,
        bounds: { column: 0, row: 0, width: 4, height: 1, coordinateSpace: "surface-cells" },
        redacted: false,
      },
    ],
    textualProjection: [{ nodeId: "1", order: 0, text: "Use cache, checkbox" }],
    liveUpdates: [],
    fullResync: true,
  };
}

function failureRecord() {
  return {
    code: "SYTUI_TASK_FAILED",
    class: "host-failure",
    operation: "task.run",
    severity: "error",
    retryability: "bounded",
    remedy: "retry the task after checking the extension state",
    terminalOutcome: "failed",
    contractId: "sytui.core",
    contractRevision: "0.8",
    instanceId: "1",
    correlationId: "1",
    generation: "1",
    traceId: "1",
    committedRevision: "1",
    cause: { kind: "error", name: "Error", messageLength: 19, redacted: true },
    redacted: true,
  };
}

function extensionManifest() {
  return {
    manifestRevision: "0.1",
    packageId: "@example/extension",
    artifactVersion: "1.0.0",
    artifactDigest: shaA,
    contractId: "sytui.core",
    contractRevision: "0.8",
    semanticHash: shaB,
    contributionId: "example.extension",
    displayName: "Example extension",
    extensionClass: "component",
    capabilityRequests: [{ capability: "task.timer", required: false, scope: "instance" }],
    resourceProfile: resourceProfile(),
    stateSchemaRevision: "0",
    platforms: ["any"],
    licenseExpression: "MIT",
    publisher: { name: "Example", source: "https://example.invalid/source" },
    provenanceDigest: null,
  };
}

function scenario() {
  return {
    spec: { contractId: "scenarios", revision: "0.2" },
    scenarioId: "keyboard-pointer-parity",
    contractHash: shaA,
    seed: "7",
    initialViewport: { columns: 80, rows: 24 },
    unicodeProfileHash: shaB,
    themeHash: shaC,
    routeEvidence: routeEvidence(),
    capabilitySnapshot: capabilitySnapshot(),
    events: [
      {
        kind: "input",
        sequence: "1",
        virtualTimeMicros: "0",
        inputId: "keyboard-activate",
        route: "keyboard",
        commandId: "dialog.open",
      },
      {
        kind: "input",
        sequence: "2",
        virtualTimeMicros: "1",
        inputId: "pointer-activate",
        route: "pointer",
        commandId: "dialog.open",
      },
      { kind: "close", sequence: "3", virtualTimeMicros: "2", reason: "normal" },
    ],
    expectedOutcome: "closed",
  };
}

function traceRecord() {
  return {
    spec: { contractId: "traces", revision: "0.2" },
    traceSchema: "0.1",
    contractHash: shaA,
    buildHash: shaB,
    sessionId: "1",
    runId: "1",
    sequence: "1",
    monotonicMicros: "10",
    semanticRevision: "1",
    frameId: "1",
    routeGeneration: "1",
    boundary: "writer",
    direction: "out",
    eventKind: "transaction",
    phase: "write",
    result: "completed",
    errorCode: null,
    viewport: { columns: 80, rows: 24 },
    capabilityProfileHash: shaA,
    unicodeProfileHash: shaB,
    themeHash: shaC,
    queueDepth: 0,
    bytesAttempted: 2,
    bytesAccepted: 2,
    droppedTraceRecords: 0,
  };
}

function benchmarkEnvironment() {
  return {
    environmentId: "linux-x64-reference",
    os: "Linux 6",
    architecture: "x64",
    cpu: "Reference CPU",
    memoryBytes: 17179869184,
    runtime: "Node 24",
    compiler: "TypeScript 7",
    powerPolicy: "performance",
    routeHash: shaA,
    artifactHash: shaB,
    clock: "monotonic",
  };
}

function benchmarkResult() {
  return {
    benchmarkRevision: "0.1",
    workloadId: "W00",
    environmentId: "linux-x64-reference",
    artifactHash: shaB,
    correctnessHash: shaC,
    status: "available",
    samples: 100,
    p50Micros: 1000,
    p95Micros: 2000,
    p99Micros: 3000,
    maxMicros: 4000,
    cpuMicros: 50000,
    allocations: 1000,
    rssBytes: 67108864,
    queuePeak: 1,
    bytes: 2,
    writeCalls: 1,
    changedCells: 2,
  };
}

const validInputs = [
  ["scene", "SceneSnapshot", sceneSnapshot()],
  [
    "scene-pointer-only",
    "SceneSnapshot",
    (() => {
      const input = sceneSnapshot();
      input.nodes[1].bindings[0].keyboardRoutes = [];
      return input;
    })(),
  ],
  [
    "scene-keyboard-only",
    "SceneSnapshot",
    (() => {
      const input = sceneSnapshot();
      input.nodes[1].bindings[0].pointerRoutes = [];
      return input;
    })(),
  ],
  ["semantic", "SemanticSnapshot", semanticSnapshot()],
  ["cell-frame", "CellFrame", cellFrame()],
  ["terminal-transaction", "TerminalTransaction", terminalTransaction()],
  ["capabilities", "CapabilitySnapshot", capabilitySnapshot()],
  ["resource-profile", "ResourceProfile", resourceProfile()],
  ["route-evidence", "RouteEvidence", routeEvidence()],
  [
    "mode-lease",
    "ModeLease",
    { mode: "raw", count: 1, priorState: "disabled", targetState: "enabled", state: "acquired" },
  ],
  ["accessibility", "AccessibilitySnapshot", accessibilitySnapshot()],
  [
    "bridge-action",
    "BridgeAction",
    {
      spec: { contractId: "accessibility", revision: "0.4" },
      sessionGeneration: "1",
      revision: "1",
      nodeId: "1",
      action: "activate",
      value: null,
    },
  ],
  ["extension-manifest", "ExtensionManifest", extensionManifest()],
  [
    "capability-request",
    "CapabilityRequest",
    { capability: "task.timer", required: false, scope: "instance" },
  ],
  ["contract-manifest", "ContractManifest", contractManifest()],
  ["contract-revision", "ContractRevisionRecord", contractManifest().revisions[0]],
  ["feature-revision", "FeatureRevision", contractManifest().requiredFeatures[0]],
  ["compatibility-axes", "CompatibilityAxes", contractManifest().compatibilityAxes],
  ["failure-record", "FailureRecord", failureRecord()],
  ["task-outcome", "TaskOutcome", { kind: "failed", taskId: "1", failure: failureRecord() }],
  ["scenario", "Scenario", scenario()],
  ["trace-record", "TraceRecord", traceRecord()],
  [
    "trace-gap",
    "TraceGap",
    {
      spec: { contractId: "traces", revision: "0.2" },
      traceSchema: "0.1",
      sessionId: "1",
      runId: "1",
      fromSequence: "2",
      toSequence: "4",
      droppedRecords: 3,
      reason: "buffer-overflow",
    },
  ],
  ["benchmark-environment", "BenchmarkEnvironment", benchmarkEnvironment()],
  ["benchmark-result", "BenchmarkResult", benchmarkResult()],
];

const invalidInputs = [
  {
    id: "duplicate-json-key",
    schemaId: "ResourceProfile",
    kind: "json-text",
    jsonText: '{"profileId":"default","profileId":"shadow"}',
    expectedCode: "SYTUI_BOUNDARY_DUPLICATE_KEY",
  },
  {
    id: "invalid-unicode",
    schemaId: "ResourceProfile",
    kind: "json-text",
    jsonText: '{"profileId":"\\uD800"}',
    expectedCode: "SYTUI_BOUNDARY_INVALID_UNICODE",
  },
  {
    id: "unsafe-numeric-projection",
    schemaId: "ResourceProfile",
    kind: "json-text",
    jsonText: '{"memoryBytes":9007199254740992}',
    expectedCode: "SYTUI_BOUNDARY_UNSAFE_NUMBER",
  },
  {
    id: "unknown-scene-field",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: { ...sceneSnapshot(), future: true },
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "missing-required-scene-field",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      delete input.revision;
      return input;
    })(),
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "uint64-out-of-range",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: { ...sceneSnapshot(), sessionGeneration: "18446744073709551616" },
    expectedCode: "SYTUI_ID_OUT_OF_RANGE",
  },
  {
    id: "pointer-routes-omitted",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      delete input.nodes[1].bindings[0].pointerRoutes;
      return input;
    })(),
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "keyboard-routes-omitted",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      delete input.nodes[1].bindings[0].keyboardRoutes;
      return input;
    })(),
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "dangling-scene-child",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      input.nodes[0].children[0] = "99";
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "scene-ownership-cycle",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      input.roots[0].nodeId = "2";
      input.nodes[0].children = [];
      input.nodes[1].children = ["1"];
      input.nodes[0].children = ["2", "3"];
      return input;
    })(),
    expectedCode: "SYTUI_GRAPH_CYCLE",
  },
  {
    id: "orphan-cell-continuation",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.cells[1].headOffset = 2;
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "cell-head-at-wrong-position",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.cells[2] = { kind: "head", spanId: "1" };
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "continuation-outside-owner-width",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.spans[0].width = 1;
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "duplicate-cell-span-ownership",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.spans.push({ ...input.spans[0], id: "3" });
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "span-exceeds-frame-row",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.spans[1].width = 2;
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "writer-offset-out-of-range",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: { ...terminalTransaction(), acceptedByteOffset: 3 },
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "transaction-output-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.outputBytes = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "transaction-operation-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.terminalOperations = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "transaction-boundary-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.writeBoundaries = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "transaction-message-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.messageBytes = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "unordered-semantic-trace",
    schemaId: "SemanticSnapshot",
    kind: "value",
    value: (() => {
      const input = semanticSnapshot();
      input.trace[1].sequence = "1";
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "dangling-accessibility-focus",
    schemaId: "AccessibilitySnapshot",
    kind: "value",
    value: { ...accessibilitySnapshot(), focusedNodeId: "99" },
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "stale-scenario-capabilities",
    schemaId: "Scenario",
    kind: "value",
    value: (() => {
      const input = scenario();
      input.capabilitySnapshot.routeGeneration = "2";
      input.capabilitySnapshot.evidence[0].routeGeneration = "2";
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "invalid-benchmark-percentiles",
    schemaId: "BenchmarkResult",
    kind: "value",
    value: { ...benchmarkResult(), p95Micros: 5000 },
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "duplicate-capability-request",
    schemaId: "ExtensionManifest",
    kind: "value",
    value: (() => {
      const input = extensionManifest();
      input.capabilityRequests.push({ ...input.capabilityRequests[0] });
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "untrusted-critical-manifest-feature",
    schemaId: "ContractManifest",
    kind: "value",
    value: Object.assign({}, contractManifest(), {
      requiredFeatures: [
        ...contractManifest().requiredFeatures,
        { featureId: "future-critical", revision: "0.1" },
      ],
    }),
    expectedCode: "SYTUI_HASH_MISMATCH",
  },
  {
    id: "terminal-control-in-unknown-field",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: { ...sceneSnapshot(), ["future\u001b[31m\u009b"]: true },
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "direct-object-cycle",
    schemaId: "SceneSnapshot",
    kind: "runtime-cycle",
    expectedCode: "SYTUI_BOUNDARY_CYCLE",
  },
];

function normalized(value) {
  const result = normalizeJsonValue(value);
  if (!result.ok) throw new Error(`artifact value normalization failed: ${result.error.code}`);
  return result.value;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const DIGEST_PLACEHOLDER = "0".repeat(64);

function canonicalValuesDigest(value) {
  const masked = JSON.parse(JSON.stringify(value));
  const manifestCases = [...masked.cases, ...masked.invalidCases].filter(
    (candidate) =>
      typeof candidate.value === "object" &&
      candidate.value !== null &&
      candidate.value.manifestDigest !== undefined,
  );
  if (manifestCases.length === 0) {
    throw new Error("canonical values are missing the ContractManifest fixture");
  }
  for (const manifestCase of manifestCases) {
    manifestCase.value.manifestDigest = DIGEST_PLACEHOLDER;
    manifestCase.value.artifactDigests = {
      canonicalValues: DIGEST_PLACEHOLDER,
      compatibilityMatrix: DIGEST_PLACEHOLDER,
      invalidFixtures: DIGEST_PLACEHOLDER,
    };
    if (typeof manifestCase.canonicalJson === "string") {
      manifestCase.canonicalJson = serializeCanonicalJson(normalized(manifestCase.value));
      manifestCase.sha256 = sha256(manifestCase.canonicalJson);
    }
  }
  const canonical = serializeCanonicalJson(normalized(masked));
  return sha256(canonical);
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function countClosedObjects(value) {
  if (value === null || typeof value !== "object") return 0;
  if (Array.isArray(value))
    return value.reduce((total, item) => total + countClosedObjects(item), 0);
  let count = 0;
  if (value.type === "object") {
    if (value.additionalProperties !== false) throw new Error("open object schema detected");
    count += 1;
  }
  for (const child of Object.values(value)) count += countClosedObjects(child);
  return count;
}

mkdirSync(schemaRoot, { recursive: true });

const fileNames = {
  "sytui.core": "sytui.core.schema.json",
  events: "events.schema.json",
  CellFrame: "cell-frame.schema.json",
  TerminalTransaction: "terminal-transaction.schema.json",
  accessibility: "accessibility.schema.json",
  scenarios: "scenarios.schema.json",
  traces: "traces.schema.json",
};

const documentReports = [];
for (const [contractId, schemaDocument] of Object.entries(SCHEMA_DOCUMENTS)) {
  const fileName = fileNames[contractId];
  if (fileName === undefined) throw new Error(`missing schema filename for ${contractId}`);
  const normalizedDocument = normalized(schemaDocument);
  const canonical = serializeCanonicalJson(normalizedDocument);
  writeFileSync(resolve(schemaRoot, fileName), json(normalizedDocument), "utf8");
  documentReports.push({
    contractId,
    revision:
      contractId === "sytui.core"
        ? "0.8"
        : contractId === "events" || contractId === "accessibility"
          ? "0.4"
          : "0.2",
    path: `schemas/${fileName}`,
    canonicalSha256: sha256(canonical),
    closedObjectSchemas: countClosedObjects(normalizedDocument),
    entrypoints: Object.entries(SCHEMA_ENTRYPOINTS)
      .filter(([, entrypoint]) => entrypoint.document === contractId)
      .map(([schemaId]) => schemaId)
      .toSorted(),
  });
}

const sortedDocumentReports = documentReports.toSorted((left, right) =>
  compareUtf16(left.contractId, right.contractId),
);
const manifest = contractManifest();
for (const documentReport of sortedDocumentReports) {
  if (manifest.schemaHashes?.[documentReport.contractId] !== documentReport.canonicalSha256) {
    throw new Error(`manifest schema hash is stale for ${documentReport.contractId}`);
  }
}
const reportPayload = {
  reportRevision: "0.8",
  contractRevision: "sytui.core:0.8",
  schemaDialect: "https://json-schema.org/draft/2020-12/schema",
  canonicalization: "RFC8785",
  closure: "additionalProperties-false-on-every-object-schema",
  manifestDigest: manifest.manifestDigest,
  identityDecision: {
    kind: "new-minor-revision",
    from: "sytui.core:0.7",
    to: "sytui.core:0.8",
    previousManifestDigest: "32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0",
    reason: "explicitly empty pointer routes extend the immutable 0.7 scene schema",
  },
  documents: sortedDocumentReports,
};
const catalogCanonical = serializeCanonicalJson(
  normalized({
    contractRevision: reportPayload.contractRevision,
    schemaDialect: reportPayload.schemaDialect,
    canonicalization: reportPayload.canonicalization,
    closure: reportPayload.closure,
    documents: reportPayload.documents,
  }),
);
const report = { ...reportPayload, catalogDigest: sha256(catalogCanonical) };
writeFileSync(resolve(outputRoot, "closed-schema-report.json"), json(report), "utf8");

const cases = validInputs.map(([id, schemaId, value]) => {
  if (typeof id !== "string" || typeof schemaId !== "string") {
    throw new Error("valid vector identity is malformed");
  }
  const result = canonicalizeContractValue(schemaId, value);
  if (!result.ok) throw new Error(`valid vector ${id} failed: ${result.error.code}`);
  return {
    id,
    schemaId,
    value: normalized(value),
    canonicalJson: result.value.canonicalJson,
    sha256: result.value.sha256,
  };
});
const canonicalValuesArtifact = {
  fixtureRevision: "0.8",
  contractRevision: "sytui.core:0.8",
  canonicalization: "RFC8785-after-closed-schema-validation",
  schemaCatalogDigest: report.catalogDigest,
  cases,
  invalidCases: invalidInputs,
};
writeFileSync(resolve(outputRoot, "canonical-values.json"), json(canonicalValuesArtifact), "utf8");

const invalidLines = invalidInputs.map(
  (fixture) =>
    `| \`${fixture.id}\` | \`${fixture.schemaId}\` | \`${fixture.expectedCode}\` | ${fixture.kind} |`,
);
const invalidReport = `# SyTUI malformed boundary fixtures

Contract: \`sytui.core:0.8\`

These vectors are rejected before canonical hashing. Diagnostics contain only
stable codes, bounded structural paths, and actionable remedies; fixture
payloads are not copied into errors. Direct runtime-only cases are constructed
by the package test and do not have a JSON representation.

| Fixture | Schema | Expected code | Input form |
| ------- | ------ | ------------- | ---------- |
${invalidLines.join("\n")}

The rejection tests preserve the prior accepted canonical value and hash. The
scene fixtures also prove unique ownership, cycle/reference rejection, and
explicit keyboard or pointer-only routing for every declared action binding.
`;
writeFileSync(resolve(outputRoot, "invalid-fixtures.md"), invalidReport, "utf8");

const expectedArtifactDigests = {
  canonicalValues: canonicalValuesDigest(canonicalValuesArtifact),
  compatibilityMatrix: sha256(
    readFileSync(resolve(checkedOutputRoot, "compatibility-matrix.json"), "utf8"),
  ),
  invalidFixtures: "",
};

const formatterPackage = JSON.parse(
  readFileSync(resolve(repositoryRoot, "node_modules/oxfmt/package.json"), "utf8"),
);
const formatterBin =
  typeof formatterPackage.bin === "string" ? formatterPackage.bin : formatterPackage.bin?.oxfmt;
if (typeof formatterBin !== "string") throw new Error("oxfmt package does not declare its CLI");
const formatterCli = resolve(
  dirname(resolve(repositoryRoot, "node_modules/oxfmt/package.json")),
  formatterBin,
);
execFileSync(
  process.execPath,
  [
    formatterCli,
    "--config",
    resolve(repositoryRoot, ".oxfmtrc.json"),
    "--write",
    resolve(outputRoot, "canonical-values.json"),
    resolve(outputRoot, "closed-schema-report.json"),
    resolve(outputRoot, "invalid-fixtures.md"),
    schemaRoot,
  ],
  { cwd: repositoryRoot, stdio: "inherit" },
);

expectedArtifactDigests.invalidFixtures = sha256(
  readFileSync(resolve(outputRoot, "invalid-fixtures.md"), "utf8"),
);
const artifactDigestsArePlaceholders = Object.values(manifest.artifactDigests).every(
  (digest) => digest === DIGEST_PLACEHOLDER,
);
if (
  !artifactDigestsArePlaceholders &&
  JSON.stringify(manifest.artifactDigests) !== JSON.stringify(expectedArtifactDigests)
) {
  throw new Error(
    `manifest artifact digests are stale; expected ${JSON.stringify(expectedArtifactDigests)}`,
  );
}

const generatedFiles = [
  "canonical-values.json",
  "closed-schema-report.json",
  "invalid-fixtures.md",
  ...Object.values(fileNames).map((fileName) => `schemas/${fileName}`),
];
if (mode === "--check") {
  try {
    for (const relativePath of generatedFiles) {
      const generated = readFileSync(resolve(outputRoot, relativePath), "utf8");
      const checked = readFileSync(resolve(checkedOutputRoot, relativePath), "utf8");
      if (generated !== checked) {
        throw new Error(
          `contract artifact ${relativePath} is stale; run npm --prefix packages/sytui-spec run artifacts:update`,
        );
      }
    }
  } finally {
    if (temporaryOutputRoot !== null) rmSync(temporaryOutputRoot, { force: true, recursive: true });
  }
}

process.stdout.write(
  `generated ${sortedDocumentReports.length} closed schemas, ${cases.length} canonical vectors, and ${invalidInputs.length} invalid vectors\n`,
);

function compareUtf16(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
