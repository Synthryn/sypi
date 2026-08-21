import { type JsonObject } from "@sytui/spec";
import { scenarioSuccess } from "./errors.ts";
import { hashJson } from "./diagnostics-shared.ts";
import { isLoadedScenario, loadScenario } from "./scenario.ts";
import type { ScenarioRunnerResult } from "./types.ts";

export type DoctorSeverity = "info" | "warning";
export type DoctorArea = "route" | "capability" | "unicode" | "scenario";

export interface DoctorFinding {
  readonly area: DoctorArea;
  readonly code: string;
  readonly severity: DoctorSeverity;
  readonly message: string;
  readonly remedy: string;
}

export interface DoctorReport {
  readonly revision: "0.1";
  readonly scenarioHash: string;
  readonly status: "healthy" | "attention";
  readonly claims: readonly string[];
  readonly findings: readonly DoctorFinding[];
  readonly artifactHash: string;
}

export function runDoctor(input: unknown): ScenarioRunnerResult<DoctorReport> {
  const loaded = isLoadedScenario(input) ? scenarioSuccess(input) : loadScenario(input);
  if (!loaded.ok) return loaded;
  const scenario = loaded.value.value;
  const findings: DoctorFinding[] = [];
  for (const hop of scenario.routeEvidence.topology) {
    findings.push({
      area: "route",
      code: "route-evidence-declared",
      severity: "info",
      message: `route evidence includes ${hop.kind}`,
      remedy: "run the matching route/profile cell before claiming physical support",
    });
  }
  for (const evidence of scenario.capabilitySnapshot.evidence) {
    if (evidence.state === "unknown") {
      findings.push({
        area: "capability",
        code: "capability-unknown",
        severity: "warning",
        message: `capability ${evidence.feature} is unknown`,
        remedy: "keep the feature on its conservative fallback until current evidence exists",
      });
    }
    if (evidence.conflict) {
      findings.push({
        area: "capability",
        code: "capability-conflict",
        severity: "warning",
        message: `capability ${evidence.feature} has conflicting evidence`,
        remedy: "resolve the current route evidence before enabling the feature",
      });
    }
  }
  findings.push({
    area: "unicode",
    code: "unicode-profile-declared",
    severity: "info",
    message: "Unicode behavior is identified by the scenario profile hash",
    remedy: "compare CellFrame evidence before changing the Unicode profile",
  });
  if (!scenario.events.some((event) => event.kind === "input")) {
    findings.push({
      area: "scenario",
      code: "scenario-no-input",
      severity: "warning",
      message: "scenario contains no input event",
      remedy: "add keyboard and pointer cases when diagnosing interaction behavior",
    });
  }
  const status: DoctorReport["status"] = findings.some((finding) => finding.severity === "warning")
    ? "attention"
    : "healthy";
  const reportValue: JsonObject = {
    revision: "0.1",
    scenarioHash: loaded.value.scenarioHash,
    status,
    claims: [
      "route and capability results are deterministic declarations",
      "Unicode results identify a profile but do not prove physical terminal behavior",
    ],
    findings: findings.map((finding): JsonObject => ({ ...finding })),
  };
  const report: DoctorReport = Object.freeze({
    revision: "0.1",
    scenarioHash: loaded.value.scenarioHash,
    status,
    claims: Object.freeze([
      "route and capability results are deterministic declarations",
      "Unicode results identify a profile but do not prove physical terminal behavior",
    ]),
    findings: Object.freeze(findings.map((finding) => Object.freeze(finding))),
    artifactHash: hashJson(reportValue),
  });
  return scenarioSuccess(report);
}
