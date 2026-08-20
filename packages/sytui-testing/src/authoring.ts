import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type ContractResult,
  type JsonObject,
  type JsonValue,
  type Scenario,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { replayScenario } from "./scenario.ts";
import type { ReplayResult, ScenarioRunnerResult } from "./types.ts";

const ADAPTER_MANIFEST_REVISION = "0.1" as const;
const ADAPTER_CONTRACT_REVISION = "0.2" as const;
const ADAPTER_MANIFEST_KEYS = Object.freeze([
  "adapterId",
  "adapterRevision",
  "artifactDigest",
  "artifactVersion",
  "contractId",
  "contractRevision",
  "fixtureIds",
  "keyboardPointerParity",
  "licenseExpression",
  "lifecycleTrace",
  "manifestDigest",
  "manifestRevision",
  "packageId",
  "peerRange",
  "publicImports",
  "supportLabel",
] as const);
const MANIFEST_DIGEST_KEYS = Object.freeze(
  ADAPTER_MANIFEST_KEYS.filter((key) => key !== "manifestDigest"),
);
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const VERSION_PATTERN =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const REVISION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const MAX_FIXTURES = 256;
const MAX_IMPORTS = 256;
const MAX_PEER_RANGE_LENGTH = 128;

export const ADAPTER_TEST_KIT_REVISION = "0.1" as const;
export const ADAPTER_CONFORMANCE_SCHEMA_REVISION = "0.1" as const;

export type AdapterSupportLabel = "supported" | "experimental" | "unavailable" | "unsupported";

export interface AdapterManifestInput {
  readonly adapterId: string;
  readonly adapterRevision: string;
  readonly artifactDigest: string;
  readonly artifactVersion: string;
  readonly fixtureIds: readonly string[];
  readonly keyboardPointerParity: true;
  readonly licenseExpression: "MIT";
  readonly lifecycleTrace: true;
  readonly packageId: string;
  readonly peerRange: string | null;
  readonly publicImports: readonly string[];
  readonly supportLabel: AdapterSupportLabel;
}

export interface AdapterTestManifest extends AdapterManifestInput {
  readonly contractId: "sytui.core";
  readonly contractRevision: typeof ADAPTER_CONTRACT_REVISION;
  readonly manifestDigest: string;
  readonly manifestRevision: typeof ADAPTER_MANIFEST_REVISION;
}

export interface AdapterManifestValidationOptions {
  readonly expectedArtifactDigest?: string;
  readonly expectedContractRevision?: typeof ADAPTER_CONTRACT_REVISION;
}

export function createAdapterManifest(input: AdapterManifestInput): AdapterTestManifest {
  const manifestWithoutDigest = Object.freeze({
    adapterId: input.adapterId,
    adapterRevision: input.adapterRevision,
    artifactDigest: input.artifactDigest,
    artifactVersion: input.artifactVersion,
    contractId: "sytui.core" as const,
    contractRevision: ADAPTER_CONTRACT_REVISION,
    fixtureIds: Object.freeze([...input.fixtureIds]),
    keyboardPointerParity: true as const,
    licenseExpression: "MIT" as const,
    lifecycleTrace: true as const,
    manifestRevision: ADAPTER_MANIFEST_REVISION,
    packageId: input.packageId,
    peerRange: input.peerRange,
    publicImports: Object.freeze([...input.publicImports]),
    supportLabel: input.supportLabel,
  });
  const manifestDigest = sha256Text(serializeCanonicalJson(manifestWithoutDigest));
  return Object.freeze({ ...manifestWithoutDigest, manifestDigest });
}

export function validateAdapterManifest(
  value: unknown,
  options: AdapterManifestValidationOptions = {},
): ContractResult<AdapterTestManifest> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const candidate = normalized.value;
  if (!isJsonObject(candidate) || !hasExactKeys(candidate, ADAPTER_MANIFEST_KEYS)) {
    return manifestFailure(
      "a closed adapter test manifest",
      "malformed manifest fields",
      "restore every required adapter manifest field and remove unknown fields",
    );
  }
  if (
    candidate.manifestRevision !== ADAPTER_MANIFEST_REVISION ||
    candidate.contractId !== "sytui.core" ||
    candidate.contractRevision !==
      (options.expectedContractRevision ?? ADAPTER_CONTRACT_REVISION) ||
    candidate.keyboardPointerParity !== true ||
    candidate.lifecycleTrace !== true ||
    candidate.licenseExpression !== "MIT" ||
    !isSupportLabel(candidate.supportLabel) ||
    !isIdentifier(candidate.adapterId) ||
    !isRevision(candidate.adapterRevision) ||
    !isIdentifier(candidate.packageId) ||
    !isVersion(candidate.artifactVersion) ||
    !isSha256(candidate.artifactDigest) ||
    !isSha256(candidate.manifestDigest) ||
    !isPeerRange(candidate.peerRange) ||
    !isIdentifierList(candidate.fixtureIds, MAX_FIXTURES, true) ||
    !isIdentifierList(candidate.publicImports, MAX_IMPORTS, true) ||
    candidate.publicImports.some(isPrivateImport)
  ) {
    return manifestFailure(
      "a SyTUI adapter manifest with public imports, parity, and bounded identity",
      "invalid adapter manifest value",
      "repair the adapter revision, contract, digest, support label, or public import list",
    );
  }
  if (options.expectedArtifactDigest !== undefined) {
    if (!isSha256(options.expectedArtifactDigest)) {
      return manifestFailure(
        "a SHA-256 expected artifact digest",
        "invalid expected artifact digest",
        "provide the packed artifact SHA-256 digest",
      );
    }
    if (candidate.artifactDigest !== options.expectedArtifactDigest) {
      return contractFailure({
        code: "SYTUI_HASH_MISMATCH",
        class: "contract-mismatch",
        operation: "manifest.verify",
        expected: [options.expectedArtifactDigest],
        received: [candidate.artifactDigest],
        remedy: "rebuild the adapter artifact and regenerate its manifest digest",
        context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
      });
    }
  }
  const withoutDigest = omitManifestDigest(candidate);
  const computedDigest = sha256Text(serializeCanonicalJson(withoutDigest));
  if (computedDigest !== candidate.manifestDigest) {
    return contractFailure({
      code: "SYTUI_HASH_MISMATCH",
      class: "contract-mismatch",
      operation: "manifest.verify",
      expected: [candidate.manifestDigest],
      received: [computedDigest],
      remedy: "regenerate manifestDigest from the exact closed manifest fields",
      context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
    });
  }
  return contractSuccess(
    Object.freeze({
      adapterId: candidate.adapterId,
      adapterRevision: candidate.adapterRevision,
      artifactDigest: candidate.artifactDigest,
      artifactVersion: candidate.artifactVersion,
      contractId: candidate.contractId,
      contractRevision: candidate.contractRevision,
      fixtureIds: Object.freeze([...candidate.fixtureIds]),
      keyboardPointerParity: candidate.keyboardPointerParity,
      licenseExpression: candidate.licenseExpression,
      lifecycleTrace: candidate.lifecycleTrace,
      manifestDigest: candidate.manifestDigest,
      manifestRevision: candidate.manifestRevision,
      packageId: candidate.packageId,
      peerRange: candidate.peerRange,
      publicImports: Object.freeze([...candidate.publicImports]),
      supportLabel: candidate.supportLabel,
    }),
  );
}

export const verifyAdapterManifest = validateAdapterManifest;

export interface SupportLabelEvidence {
  readonly candidate: "supported" | "experimental";
  readonly fixtureCount: number;
  readonly passedFixtureCount: number;
  readonly keyboardPointerParity: boolean;
  readonly lifecycleParity: boolean;
  readonly peerRangeMatched: boolean;
  readonly publicBoundary: boolean;
}

export interface SupportLabelDecision {
  readonly label: AdapterSupportLabel;
  readonly claim: "adapter-conformance" | "not-supported";
  readonly reasons: readonly string[];
  readonly conditions: readonly string[];
  readonly digest: string;
}

export function decideAdapterSupportLabel(evidence: SupportLabelEvidence): SupportLabelDecision {
  const reasons: string[] = [];
  const conditions: string[] = [];
  if (!isCount(evidence.fixtureCount) || !isCount(evidence.passedFixtureCount)) {
    reasons.push("fixture counts are outside the bounded support decision range");
  } else if (evidence.fixtureCount === 0) {
    reasons.push("no conformance fixtures were executed");
  } else if (evidence.passedFixtureCount !== evidence.fixtureCount) {
    reasons.push("one or more conformance fixtures failed");
  }
  if (!evidence.keyboardPointerParity)
    reasons.push("keyboard and pointer routes are not equivalent");
  if (!evidence.lifecycleParity) reasons.push("lifecycle traces are not equivalent");
  if (!evidence.publicBoundary) reasons.push("the adapter boundary contains a private import");
  if (!evidence.peerRangeMatched)
    conditions.push("the declared framework peer range must match the witness");

  let label: AdapterSupportLabel;
  if (!evidence.peerRangeMatched) label = "unavailable";
  else if (reasons.length > 0) label = "unsupported";
  else label = evidence.candidate;
  if (label === "supported" || label === "experimental") {
    conditions.push("physical terminal and native accessibility support are separate claims");
  }
  const claim: SupportLabelDecision["claim"] =
    label === "supported" || label === "experimental" ? "adapter-conformance" : "not-supported";
  const decisionValue = { label, claim, reasons, conditions };
  return Object.freeze({
    label,
    claim: decisionValue.claim,
    reasons: Object.freeze([...reasons]),
    conditions: Object.freeze([...conditions]),
    digest: sha256Text(serializeCanonicalJson(decisionValue)),
  });
}

export const supportLabel = decideAdapterSupportLabel;

export interface AdapterFixtureAction {
  readonly actionId: string;
  readonly commandId: string;
  readonly keyboard: Readonly<{ readonly key: string; readonly modifiers: readonly string[] }>;
  readonly pointer: Readonly<{
    readonly button: "primary" | "secondary" | "auxiliary";
    readonly column: number;
    readonly gesture: "activate" | "context" | "drag" | "scroll";
    readonly row: number;
  }>;
}

export interface AdapterFixture {
  readonly fixtureId: string;
  readonly description: string;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly scene: JsonValue;
  readonly actions: readonly AdapterFixtureAction[];
  readonly scenario: Scenario;
}

export interface AdapterActionResult {
  readonly actionId: string;
  readonly commandId: string;
  readonly keyboard: "completed" | "cancelled" | "failed" | "rejected";
  readonly pointer: "completed" | "cancelled" | "failed" | "rejected";
}

export interface AdapterConformanceOutput {
  readonly scene: unknown;
  readonly accessibility: unknown;
  readonly cellFrame: unknown;
  readonly actions: readonly AdapterActionResult[];
  readonly lifecycle: readonly string[];
}

export interface AdapterConformanceAdapter {
  readonly manifest: unknown;
  readonly run: (fixture: AdapterFixture) => AdapterConformanceOutput;
}

export interface AdapterFixtureResult {
  readonly fixtureId: string;
  readonly replay: ReplayResult;
  readonly adapters: readonly AdapterFixtureAdapterResult[];
  readonly equal: boolean;
  readonly differences: readonly AdapterFixtureDifference[];
}

export interface AdapterFixtureAdapterResult {
  readonly adapterId: string;
  readonly support: SupportLabelDecision;
  readonly sceneHash: string;
  readonly accessibilityHash: string;
  readonly cellFrameHash: string;
  readonly lifecycleHash: string;
  readonly actionParity: boolean;
}

export interface AdapterFixtureDifference {
  readonly adapterId: string;
  readonly field: "scene" | "accessibility" | "cell-frame" | "lifecycle" | "actions";
  readonly expectedHash: string;
  readonly receivedHash: string;
}

export interface AdapterConformanceReport {
  readonly kitRevision: typeof ADAPTER_TEST_KIT_REVISION;
  readonly fixtureCount: number;
  readonly adapterCount: number;
  readonly passedFixtureCount: number;
  readonly equal: boolean;
  readonly fixtures: readonly AdapterFixtureResult[];
  readonly supportLabels: Readonly<Record<string, AdapterSupportLabel>>;
  readonly reportHash: string;
}

export function runAdapterConformance(
  adapters: readonly AdapterConformanceAdapter[],
  fixtures: readonly AdapterFixture[] = ADAPTER_FIXTURE_CORPUS,
): ScenarioRunnerResult<AdapterConformanceReport> {
  if (adapters.length === 0 || adapters.length > 16) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["between one and sixteen adapter implementations"],
      [String(adapters.length)],
      "provide a bounded non-empty adapter implementation list",
      null,
    );
  }
  if (fixtures.length === 0 || fixtures.length > MAX_FIXTURES) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      [`between one and ${MAX_FIXTURES} adapter fixtures`],
      [String(fixtures.length)],
      "provide a bounded non-empty fixture corpus",
      null,
    );
  }
  const manifests: AdapterTestManifest[] = [];
  for (const adapter of adapters) {
    const manifest = validateAdapterManifest(adapter.manifest);
    if (!manifest.ok) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["a valid adapter test manifest"],
        [manifest.error.code],
        "repair the adapter manifest before running conformance",
        manifest.error.code,
      );
    }
    manifests.push(manifest.value);
  }
  const fixtureResults: AdapterFixtureResult[] = [];
  let passedFixtureCount = 0;
  for (const fixture of fixtures) {
    const fixtureCheck = validateFixture(fixture);
    if (!fixtureCheck.ok) return fixtureCheck;
    if (manifests.some((manifest) => !manifest.fixtureIds.includes(fixture.fixtureId))) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["every adapter manifest to name every fixture in the corpus"],
        [`fixture ${fixture.fixtureId} is absent from an adapter manifest`],
        "regenerate the adapter manifest with the complete fixture ID list",
        null,
      );
    }
    const replay = replayScenario(fixture.scenario, {
      target: {
        dispatch: (event) => ({
          ok: true,
          value: {
            status: "accepted" as const,
            evidence: [
              {
                class: "adapter" as const,
                payload: { fixtureId: fixture.fixtureId, eventKind: event.kind },
              },
            ],
          },
        }),
      },
    });
    if (!replay.ok) return replay;
    const adapterResults: AdapterFixtureAdapterResult[] = [];
    const canonicalOutputs: CanonicalAdapterOutput[] = [];
    for (let index = 0; index < adapters.length; index += 1) {
      const adapter = adapters[index];
      const manifest = manifests[index];
      let output: AdapterConformanceOutput;
      try {
        output = adapter.run(fixture);
      } catch (cause: unknown) {
        return scenarioFailure(
          "SYTUI_SCENARIO_INVALID",
          "invalid-input",
          ["an adapter that returns one complete conformance output"],
          ["adapter threw during fixture execution"],
          "return a complete output and keep framework failures inside the adapter",
          null,
          { cause: redactedCause(cause) },
        );
      }
      const canonical = canonicalAdapterOutput(output, fixture);
      if (!canonical.ok) return canonical;
      canonicalOutputs.push(canonical.value);
      const actionParity = canonical.value.actions.every(
        (action) => action.keyboard === "completed" && action.pointer === "completed",
      );
      const support = decideAdapterSupportLabel({
        candidate: manifest.supportLabel === "experimental" ? "experimental" : "supported",
        fixtureCount: fixtures.length,
        passedFixtureCount: fixtures.length,
        keyboardPointerParity: actionParity,
        lifecycleParity: canonical.value.lifecycle.length > 0,
        peerRangeMatched: manifest.peerRange === null || manifest.peerRange.length > 0,
        publicBoundary: manifest.publicImports.every((entry) => !isPrivateImport(entry)),
      });
      adapterResults.push(
        Object.freeze({
          adapterId: manifest.adapterId,
          support,
          sceneHash: canonical.value.sceneHash,
          accessibilityHash: canonical.value.accessibilityHash,
          cellFrameHash: canonical.value.cellFrameHash,
          lifecycleHash: canonical.value.lifecycleHash,
          actionParity,
        }),
      );
    }
    const differences: AdapterFixtureDifference[] = [];
    const baseline = canonicalOutputs[0];
    if (baseline === undefined) return internalFailure("missing adapter conformance baseline");
    const expectedScene = canonicalJson(fixture.scene, "fixture scene");
    if (!expectedScene.ok) return expectedScene;
    appendDifference(
      adapterResults[0]?.adapterId ?? "adapter-0",
      "scene",
      expectedScene.value.hash,
      baseline.sceneHash,
      differences,
    );
    for (let index = 1; index < canonicalOutputs.length; index += 1) {
      const candidate = canonicalOutputs[index];
      const adapterId = adapterResults[index]?.adapterId ?? `adapter-${index}`;
      appendDifference(adapterId, "scene", baseline.sceneHash, candidate.sceneHash, differences);
      appendDifference(
        adapterId,
        "accessibility",
        baseline.accessibilityHash,
        candidate.accessibilityHash,
        differences,
      );
      appendDifference(
        adapterId,
        "cell-frame",
        baseline.cellFrameHash,
        candidate.cellFrameHash,
        differences,
      );
      appendDifference(
        adapterId,
        "lifecycle",
        baseline.lifecycleHash,
        candidate.lifecycleHash,
        differences,
      );
      appendDifference(
        adapterId,
        "actions",
        baseline.actionsHash,
        candidate.actionsHash,
        differences,
      );
    }
    const equal = differences.length === 0 && adapterResults.every((result) => result.actionParity);
    if (equal) passedFixtureCount += 1;
    fixtureResults.push(
      Object.freeze({
        fixtureId: fixture.fixtureId,
        replay: replay.value,
        adapters: Object.freeze(adapterResults),
        equal,
        differences: Object.freeze(differences),
      }),
    );
  }
  const supportLabels: Record<string, AdapterSupportLabel> = {};
  for (const fixture of fixtureResults) {
    for (const adapter of fixture.adapters) {
      const current = supportLabels[adapter.adapterId];
      supportLabels[adapter.adapterId] = !fixture.equal
        ? "unsupported"
        : current === "unsupported" || current === "unavailable"
          ? current
          : adapter.support.label;
    }
  }
  const equal = passedFixtureCount === fixtures.length;
  const reportPayload = {
    kitRevision: ADAPTER_TEST_KIT_REVISION,
    fixtureCount: fixtures.length,
    adapterCount: adapters.length,
    passedFixtureCount,
    equal,
    fixtures: fixtureResults.map((fixture) => ({
      fixtureId: fixture.fixtureId,
      equal: fixture.equal,
      differences: fixture.differences,
      adapters: fixture.adapters.map((adapter) => ({
        adapterId: adapter.adapterId,
        support: adapter.support.label,
        sceneHash: adapter.sceneHash,
        accessibilityHash: adapter.accessibilityHash,
        cellFrameHash: adapter.cellFrameHash,
        lifecycleHash: adapter.lifecycleHash,
        actionParity: adapter.actionParity,
      })),
      replayArtifactHash: fixture.replay.artifactHash,
    })),
  };
  const reportJson = normalizeJsonValue(reportPayload);
  if (!reportJson.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a canonical JSON conformance report"],
      ["report serialization failed"],
      "keep adapter conformance output JSON-compatible",
      reportJson.error.code,
    );
  }
  return scenarioSuccess(
    Object.freeze({
      kitRevision: ADAPTER_TEST_KIT_REVISION,
      fixtureCount: fixtures.length,
      adapterCount: adapters.length,
      passedFixtureCount,
      equal,
      fixtures: Object.freeze(fixtureResults),
      supportLabels: Object.freeze({ ...supportLabels }),
      reportHash: sha256Text(serializeCanonicalJson(reportJson.value)),
    }),
  );
}

export const runConformanceReport = runAdapterConformance;

interface CanonicalAdapterOutput {
  readonly sceneHash: string;
  readonly accessibilityHash: string;
  readonly cellFrameHash: string;
  readonly lifecycleHash: string;
  readonly actionsHash: string;
  readonly actions: readonly AdapterActionResult[];
  readonly lifecycle: readonly string[];
}

function canonicalAdapterOutput(
  output: AdapterConformanceOutput,
  fixture: AdapterFixture,
): ScenarioRunnerResult<CanonicalAdapterOutput> {
  if (
    output === null ||
    typeof output !== "object" ||
    !Array.isArray(output.actions) ||
    !Array.isArray(output.lifecycle) ||
    output.lifecycle.length > MAX_FIXTURES ||
    output.lifecycle.some((entry) => typeof entry !== "string" || entry.length > 128)
  ) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["one complete bounded adapter conformance output"],
      ["malformed lifecycle or action output"],
      "return arrays for lifecycle and paired actions with bounded text",
      null,
    );
  }
  const scene = canonicalJson(output.scene, "scene");
  const accessibility = canonicalJson(output.accessibility, "accessibility");
  const cellFrame = canonicalJson(output.cellFrame, "cell frame");
  const lifecycle = canonicalJson(output.lifecycle, "lifecycle trace");
  if (!scene.ok) return scene;
  if (!accessibility.ok) return accessibility;
  if (!cellFrame.ok) return cellFrame;
  if (!lifecycle.ok) return lifecycle;
  if (!Array.isArray(output.actions) || output.actions.length !== fixture.actions.length) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      [`${fixture.actions.length} paired adapter action outcomes`],
      ["missing or extra adapter action outcomes"],
      "return one keyboard and pointer outcome for every fixture action",
      null,
    );
  }
  const rawActions: readonly unknown[] = output.actions;
  const actions: AdapterActionResult[] = [];
  for (let index = 0; index < fixture.actions.length; index += 1) {
    const expected = fixture.actions[index];
    const candidate = rawActions[index];
    if (
      !isActionResult(candidate) ||
      candidate.actionId !== expected?.actionId ||
      candidate.commandId !== expected.commandId
    ) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["ordered action outcomes with stable IDs and statuses"],
        ["malformed adapter action outcome"],
        "return keyboard and pointer outcomes in fixture order",
        null,
      );
    }
    actions.push(Object.freeze({ ...candidate }));
  }
  const actionsJson = canonicalJson(actions, "actions");
  if (!actionsJson.ok) return actionsJson;
  return scenarioSuccess(
    Object.freeze({
      sceneHash: scene.value.hash,
      accessibilityHash: accessibility.value.hash,
      cellFrameHash: cellFrame.value.hash,
      lifecycleHash: lifecycle.value.hash,
      actionsHash: actionsJson.value.hash,
      actions: Object.freeze(actions),
      lifecycle: output.lifecycle,
    }),
  );
}

function validateFixture(fixture: AdapterFixture): ScenarioRunnerResult<null> {
  if (
    !isIdentifier(fixture.fixtureId) ||
    fixture.description.length === 0 ||
    fixture.description.length > 512 ||
    fixture.actions.length > 256 ||
    !Number.isSafeInteger(fixture.viewport.columns) ||
    !Number.isSafeInteger(fixture.viewport.rows) ||
    fixture.viewport.columns < 0 ||
    fixture.viewport.rows < 0
  ) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a bounded adapter fixture identifier and action list"],
      ["malformed fixture identity"],
      "use a bounded fixture ID and at most 256 paired actions",
      null,
    );
  }
  const scene = canonicalJson(fixture.scene, "fixture scene");
  if (!scene.ok) return scene;
  const validatedScene = validateContractValue("SceneSnapshot", fixture.scene);
  if (!validatedScene.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a closed SceneSnapshot from the sytui.core contract"],
      [validatedScene.error.code],
      "provide a closed SceneSnapshot fixture from the current SyTUI contract",
      validatedScene.error.code,
    );
  }
  for (const action of fixture.actions) {
    if (
      !isIdentifier(action.actionId) ||
      !isIdentifier(action.commandId) ||
      action.keyboard.key.length === 0 ||
      action.keyboard.key.length > 64 ||
      action.pointer.column < 0 ||
      action.pointer.row < 0
    ) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["paired bounded keyboard and pointer fixture routes"],
        ["malformed fixture action"],
        "provide one keyboard and one pointer route for every action",
        null,
      );
    }
  }
  const replay = replayScenario(fixture.scenario);
  if (!replay.ok) return replay;
  return scenarioSuccess(null);
}

function canonicalJson(
  value: unknown,
  label: string,
): ScenarioRunnerResult<Readonly<{ readonly hash: string; readonly value: JsonValue }>> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a JSON-compatible adapter artifact"],
      [`non-JSON ${label}`],
      `return a bounded JSON-compatible ${label} artifact`,
      normalized.error.code,
    );
  }
  return scenarioSuccess(
    Object.freeze({
      hash: sha256Text(serializeCanonicalJson(normalized.value)),
      value: normalized.value,
    }),
  );
}

function appendDifference(
  adapterId: string,
  field: AdapterFixtureDifference["field"],
  expectedHash: string,
  receivedHash: string,
  target: AdapterFixtureDifference[],
): void {
  if (expectedHash === receivedHash || target.length >= 256) return;
  target.push(Object.freeze({ adapterId, field, expectedHash, receivedHash }));
}

function manifestFailure(
  expected: string,
  received: string,
  remedy: string,
): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_MANIFEST_MALFORMED",
    class: "invalid-input",
    operation: "manifest.verify",
    expected: [expected],
    received: [received],
    remedy,
    context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
  });
}

function internalFailure(received: string): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_SCENARIO_INVALID",
    "invalid-input",
    ["a complete adapter conformance baseline"],
    [received],
    "rerun the bounded adapter conformance corpus",
    null,
  );
}

function redactedCause(cause: unknown) {
  const isError = cause instanceof Error;
  return {
    kind: isError ? ("error" as const) : ("unknown" as const),
    name: isError ? ("Error" as const) : ("unknown" as const),
    messageLength: isError ? cause.message.length : null,
    redacted: true as const,
  };
}

function omitManifestDigest(value: JsonObject): JsonObject {
  const result: Record<string, JsonValue> = {};
  for (const key of MANIFEST_DIGEST_KEYS) {
    const field = value[key];
    if (field !== undefined) result[key] = field;
  }
  return result;
}

function orderedKeys(values: readonly string[]): readonly string[] {
  const ordered: string[] = [];
  for (const value of values) {
    let index = 0;
    while (index < ordered.length && ordered[index] < value) index += 1;
    ordered.splice(index, 0, value);
  }
  return ordered;
}

function hasExactKeys(value: JsonObject, keys: readonly string[]): boolean {
  const actual = orderedKeys(Object.keys(value));
  const expected = orderedKeys(keys);
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

function isIdentifierList(
  value: unknown,
  limit: number,
  requireNonEmpty = false,
): value is readonly string[] {
  if (!Array.isArray(value) || value.length > limit || (requireNonEmpty && value.length === 0)) {
    return false;
  }
  const entries: readonly unknown[] = value;
  return entries.every(isIdentifier);
}

function isRevision(value: unknown): value is string {
  return typeof value === "string" && REVISION_PATTERN.test(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION_PATTERN.test(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

function isPeerRange(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length <= MAX_PEER_RANGE_LENGTH);
}

function isSupportLabel(value: unknown): value is AdapterSupportLabel {
  return (
    value === "supported" ||
    value === "experimental" ||
    value === "unavailable" ||
    value === "unsupported"
  );
}

function isPrivateImport(value: string): boolean {
  return (
    value.startsWith("#") ||
    value.includes("/src/") ||
    value.includes("/dist/") ||
    value.includes("\\")
  );
}

function isActionStatus(value: unknown): value is AdapterActionResult["keyboard"] {
  return (
    value === "completed" || value === "cancelled" || value === "failed" || value === "rejected"
  );
}

function isActionResult(value: unknown): value is AdapterActionResult {
  return (
    isRecord(value) &&
    isIdentifier(value.actionId) &&
    isIdentifier(value.commandId) &&
    isActionStatus(value.keyboard) &&
    isActionStatus(value.pointer)
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_FIXTURES;
}

export const ADAPTER_FIXTURE_CORPUS: readonly AdapterFixture[] = Object.freeze([
  Object.freeze({
    fixtureId: "adapter-shell-activate",
    description: "a focused semantic action has equal keyboard and pointer routes",
    viewport: Object.freeze({ columns: 80, rows: 24 }),
    scene: Object.freeze({
      spec: Object.freeze({ contractId: "sytui.core", revision: "0.2" }),
      sessionGeneration: "7",
      baseRevision: null,
      revision: "1",
      surfaces: Object.freeze([
        Object.freeze({
          id: "1",
          kind: "fullscreen",
          columns: 80,
          rows: 24,
          ownership: "entire-viewport",
        }),
      ]),
      roots: Object.freeze([Object.freeze({ surfaceId: "1", nodeId: "1" })]),
      nodes: Object.freeze([
        Object.freeze({
          id: "1",
          kind: "View",
          children: Object.freeze(["2"]),
          props: Object.freeze({ kind: "view", label: "shell" }),
          style: fixtureStyle(),
          semantics: Object.freeze({
            role: "application",
            name: "shell",
            description: null,
            value: null,
            state: Object.freeze({
              checked: null,
              disabled: false,
              expanded: null,
              selected: false,
            }),
            relationships: Object.freeze([]),
            live: "off",
            sensitive: false,
          }),
          bindings: Object.freeze([]),
          portalTarget: null,
        }),
        Object.freeze({
          id: "2",
          kind: "Text",
          children: Object.freeze([]),
          props: Object.freeze({ kind: "text", text: "ready", selectable: true }),
          style: fixtureStyle(),
          semantics: Object.freeze({
            role: "button",
            name: "ready",
            description: null,
            value: "ready",
            state: Object.freeze({
              checked: null,
              disabled: false,
              expanded: null,
              selected: false,
            }),
            relationships: Object.freeze([]),
            live: "off",
            sensitive: false,
          }),
          bindings: Object.freeze([
            Object.freeze({
              actionId: "1",
              commandId: "shell.activate",
              title: "activate shell",
              disabled: false,
              keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Enter"]) })]),
              pointerRoutes: Object.freeze([
                Object.freeze({ gesture: "activate", button: "primary" }),
              ]),
            }),
          ]),
          portalTarget: null,
        }),
      ]),
    }),
    actions: Object.freeze([
      Object.freeze({
        actionId: "1",
        commandId: "shell.activate",
        keyboard: Object.freeze({ key: "Enter", modifiers: Object.freeze([]) }),
        pointer: Object.freeze({ button: "primary", column: 0, gesture: "activate", row: 0 }),
      }),
    ]),
    scenario: createFixtureScenario(),
  }),
]);

function fixtureStyle(): JsonValue {
  return Object.freeze({
    layout: Object.freeze({
      direction: "column",
      width: Object.freeze({ kind: "auto" }),
      height: Object.freeze({ kind: "auto" }),
      gap: 0,
      padding: 0,
      overflow: "visible",
    }),
    paint: Object.freeze({
      foreground: "default",
      background: "default",
      emphasis: Object.freeze([]),
    }),
    interaction: Object.freeze({ disabled: false, focusable: false, pointerEvents: "auto" }),
  });
}

function createFixtureScenario(): Scenario {
  return Object.freeze({
    spec: Object.freeze({ contractId: "scenarios", revision: "0.2" }),
    scenarioId: "adapter-shell-replay",
    contractHash: "b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876",
    seed: "11",
    initialViewport: Object.freeze({ columns: 80, rows: 24 }),
    unicodeProfileHash: "0".repeat(64),
    themeHash: "1".repeat(64),
    routeEvidence: Object.freeze({
      routeId: "fixture-route",
      routeGeneration: "1",
      observedAt: "0",
      topology: Object.freeze([
        Object.freeze({
          name: "fixture-terminal",
          kind: "terminal",
          version: "0.1",
          configurationHash: null,
        }),
      ]),
    }),
    capabilitySnapshot: Object.freeze({ routeGeneration: "1", evidence: Object.freeze([]) }),
    events: Object.freeze([
      Object.freeze({
        kind: "input",
        sequence: "0",
        virtualTimeMicros: "0",
        inputId: "keyboard-activate",
        route: "keyboard",
        commandId: "shell.activate",
      }),
      Object.freeze({
        kind: "input",
        sequence: "1",
        virtualTimeMicros: "1",
        inputId: "pointer-activate",
        route: "pointer",
        commandId: "shell.activate",
      }),
      Object.freeze({
        kind: "close",
        sequence: "2",
        virtualTimeMicros: "2",
        reason: "normal",
      }),
    ]),
    expectedOutcome: "closed",
  });
}
