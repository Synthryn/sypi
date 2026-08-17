import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  type JsonObject,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { loadScenario } from "./scenario.ts";
import type {
  GoldenArtifact,
  GoldenUpdateAuthorization,
  LoadedScenario,
  ScenarioRunnerResult,
} from "./types.ts";

const SCENARIO_CONTRACT_REVISION = "scenarios:0.2";

export function authorizeGoldenUpdate(
  authorization: Partial<GoldenUpdateAuthorization>,
): ScenarioRunnerResult<GoldenUpdateAuthorization> {
  const reason = authorization.reason?.trim() ?? "";
  const contractRevision = authorization.contractRevision?.trim() ?? "";
  const profileVersion = authorization.profileVersion?.trim() ?? "";
  if (reason.length === 0 || contractRevision.length === 0 || profileVersion.length === 0) {
    return scenarioFailure(
      "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED",
      "invalid-input",
      ["a non-empty reason, contract revision, and profile version"],
      [
        reason.length === 0 ? "missing reason" : "reason present",
        contractRevision.length === 0 ? "missing contract revision" : "contract revision present",
        profileVersion.length === 0 ? "missing profile version" : "profile version present",
      ],
      "provide --reason, --contract, and --profile before updating a golden artifact",
    );
  }
  if (contractRevision !== SCENARIO_CONTRACT_REVISION) {
    return scenarioFailure(
      "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED",
      "invalid-input",
      [SCENARIO_CONTRACT_REVISION],
      [contractRevision],
      "use the exact scenarios contract revision for the fixture being updated",
    );
  }
  return scenarioSuccess(Object.freeze({ reason, contractRevision, profileVersion }));
}

export function createGoldenArtifact(
  input: unknown,
  authorization: Partial<GoldenUpdateAuthorization>,
): ScenarioRunnerResult<GoldenArtifact> {
  const authorized = authorizeGoldenUpdate(authorization);
  if (!authorized.ok) return authorized;
  const loaded = isLoadedScenario(input) ? scenarioSuccess(input) : loadScenario(input);
  if (!loaded.ok) return loaded;

  const normalizedScenario = normalizeJsonValue(loaded.value.value);
  if (!normalizedScenario.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a JSON-compatible Scenario value"],
      ["non-JSON scenario value"],
      "reload the canonical scenario before updating its golden artifact",
      normalizedScenario.error.code,
    );
  }
  const authorizationValue: JsonObject = {
    contractRevision: authorized.value.contractRevision,
    profileVersion: authorized.value.profileVersion,
    reason: authorized.value.reason,
  };
  const artifact: JsonObject = {
    authorization: authorizationValue,
    scenario: normalizedScenario.value,
  };
  const canonicalJson = serializeCanonicalJson(artifact);
  return scenarioSuccess(
    Object.freeze({
      authorization: authorized.value,
      scenario: loaded.value.value,
      canonicalJson,
      sha256: sha256Text(canonicalJson),
    }),
  );
}

function isLoadedScenario(value: unknown): value is LoadedScenario {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    "canonicalJson" in value &&
    "scenarioHash" in value
  );
}
