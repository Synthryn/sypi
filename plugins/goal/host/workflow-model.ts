import {
  isPluginHostId,
  isPluginHostRevision,
} from "../../../packages/protocol/src/plugin-host-contract.ts";
import {
  captureGoalData,
  captureGoalEnvelope,
  exactGoalObject,
  IncompatibleGoalDataError,
  isGoalText,
  type EnvelopeV1,
  type Id,
  type Phase,
  type Ref,
  type Revision,
  type AdmittedV1,
} from "../src/protocol.ts";

interface ObservationBinding {
  readonly workflowId: Id;
  readonly sourceRevision: Revision;
  readonly workId: Ref | null;
  readonly progressNote: string;
}
export type GoalObservation = ObservationBinding &
  (
    | { readonly kind: "progress" | "stop" | "quiescent" | "completion" | "uncertain" }
    | { readonly kind: "resume-result"; readonly result: AdmittedV1 }
  );
export type GoalProjection =
  | {
      readonly status: "proposed";
      readonly expectedRevision: Revision;
      readonly progressNote: string;
      readonly projectedPhase: Phase;
    }
  | {
      readonly status: "refused";
      readonly reason: "invalid" | "incompatible" | "conflict" | "uncertainty" | "already-terminal";
    };

const refuse = (
  reason: "invalid" | "conflict" | "uncertainty" | "already-terminal",
): GoalProjection => ({ status: "refused", reason });

// Observations never certify quiescence/completion or mutate a checkpoint. The host
// must independently derive authoritative phase and validate its canonical frontier.
export function reduceGoal(input: EnvelopeV1, observation: GoalObservation): GoalProjection {
  let envelope: EnvelopeV1;
  let event: Record<string, unknown>;
  try {
    envelope = captureGoalEnvelope(input);
    const captured = captureGoalData(observation);
    const keys = ["kind", "workflowId", "sourceRevision", "workId", "progressNote"];
    if (exactGoalObject(captured, [...keys, "result"]) && captured["kind"] === "resume-result")
      keys.push("result");
    if (!exactGoalObject(captured, keys)) return { status: "refused", reason: "invalid" };
    event = captured;
  } catch (error) {
    return {
      status: "refused",
      reason: error instanceof IncompatibleGoalDataError ? "incompatible" : "invalid",
    };
  }
  if (
    !isPluginHostId(event["workflowId"]) ||
    !isPluginHostRevision(event["sourceRevision"]) ||
    !(event["workId"] === null || isPluginHostId(event["workId"])) ||
    !isGoalText(event["progressNote"], 2048)
  )
    return refuse("invalid");
  const expectedSource =
    event["kind"] === "resume-result" ? envelope.lastResume?.sourceRevision : envelope.revision;
  if (
    event["workflowId"] !== envelope.workflowId ||
    event["sourceRevision"] !== expectedSource ||
    event["workId"] !== envelope.currentWorkId
  )
    return refuse("conflict");
  const phase = envelope.payload.phase;
  if (phase === "unknown") return refuse("uncertainty");
  if (phase === "completed") return refuse("already-terminal");
  let projectedPhase: Phase;
  switch (event["kind"]) {
    case "progress":
      if (phase !== "running") return refuse("conflict");
      projectedPhase = "running";
      break;
    case "stop":
      if (phase !== "running") return refuse("conflict");
      projectedPhase = "stopping";
      break;
    case "quiescent":
      if (phase !== "stopping") return refuse("conflict");
      projectedPhase = "stopped";
      break;
    case "completion":
      if (phase !== "running") return refuse("conflict");
      projectedPhase = "completed";
      break;
    case "uncertain":
      if (phase !== "running" && phase !== "stopping") return refuse("conflict");
      projectedPhase = "unknown";
      break;
    case "resume-result": {
      const result = event["result"];
      const resume = envelope.lastResume;
      if (
        !exactGoalObject(result, ["status", "workflowId", "workId", "revision"]) ||
        result["status"] !== "admitted" ||
        !isPluginHostId(result["workflowId"]) ||
        !isPluginHostId(result["workId"]) ||
        !isPluginHostRevision(result["revision"])
      )
        return refuse("invalid");
      if (
        phase !== "running" ||
        resume === null ||
        resume.sourceRevision !== event["sourceRevision"] ||
        result["workflowId"] !== envelope.workflowId ||
        result["workId"] !== envelope.currentWorkId ||
        result["workId"] !== resume.linkedWorkId ||
        result["revision"] !== envelope.revision ||
        result["revision"] !== resume.admittedRevision
      )
        return refuse("conflict");
      projectedPhase = "running";
      break;
    }
    default:
      return refuse("invalid");
  }
  return Object.freeze({
    status: "proposed",
    expectedRevision: envelope.revision,
    progressNote: event["progressNote"],
    projectedPhase,
  });
}
