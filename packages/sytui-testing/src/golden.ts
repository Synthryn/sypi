import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  type JsonObject,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { isLoadedScenario, loadScenario } from "./scenario.ts";
import type { GoldenArtifact, GoldenUpdateAuthorization, ScenarioRunnerResult } from "./types.ts";

const SCENARIO_CONTRACT_REVISION = "scenarios:0.2";

export function authorizeGoldenUpdate(
  authorization: Partial<GoldenUpdateAuthorization>,
): ScenarioRunnerResult<GoldenUpdateAuthorization> {
  const reason = authorization.reason?.trim() ?? "";
  const contractRevision = authorization.contractRevision?.trim() ?? "";
  const profileVersion = authorization.profileVersion?.trim() ?? "";
  if (
    reason.length === 0 ||
    contractRevision.length === 0 ||
    profileVersion.length === 0 ||
    authorization.reviewedDiff !== true
  ) {
    return scenarioFailure(
      "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED",
      "invalid-input",
      ["a non-empty reason, contract revision, profile version, and reviewed diff"],
      [
        reason.length === 0 ? "missing reason" : "reason present",
        contractRevision.length === 0 ? "missing contract revision" : "contract revision present",
        profileVersion.length === 0 ? "missing profile version" : "profile version present",
        authorization.reviewedDiff === true ? "reviewed diff present" : "missing reviewed diff",
      ],
      "provide --reason, --contract, --profile, and --reviewed-diff after reviewing the diff",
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
  return scenarioSuccess(
    Object.freeze({ reason, contractRevision, profileVersion, reviewedDiff: true }),
  );
}

export function createGoldenArtifact(
  input: unknown,
  authorization: Partial<GoldenUpdateAuthorization>,
): ScenarioRunnerResult<GoldenArtifact> {
  const authorized = authorizeGoldenUpdate(authorization);
  if (!authorized.ok) return authorized;
  const source = isLoadedScenario(input) ? input.value : input;
  const loaded = loadScenario(source);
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
    reviewedDiff: authorized.value.reviewedDiff,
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
