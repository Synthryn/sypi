import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseControlFrame,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import { object } from "../../../helpers/service-provider-rpc.ts";

function projectionOf(snapshot: ControlObject): ControlObject {
  const frame = snapshot["frame"];
  if (typeof frame !== "string") throw new Error("runtime snapshot omitted its frame");
  return object(parseControlFrame(new TextEncoder().encode(frame)).value);
}

function latestOf(projection: ControlObject): ControlObject {
  const recent = projection["recent"];
  if (!Array.isArray(recent) || recent.length === 0) {
    throw new Error("runtime snapshot omitted its latest event");
  }
  return object(recent.at(-1));
}

/** Throws unless the snapshot ends on an accepted, unfinished submission of the selected profile. */
export function readyExecutionOf(snapshot: ControlObject): ControlObject {
  const projection = projectionOf(snapshot);
  const submissions = object(projection["state"])["submissions"];
  if (!Array.isArray(submissions) || submissions.length === 0) {
    throw new Error("runtime snapshot omitted its active execution");
  }
  const lastEvent = object(latestOf(projection)["event"]);
  if (
    lastEvent["kind"] !== "submission.accepted" ||
    lastEvent["disposition"] !== "started" ||
    lastEvent["execution"] === null
  ) {
    throw new Error("runtime snapshot did not end with a ready execution");
  }
  const submission = submissions
    .map(object)
    .find((item) => item["submissionId"] === lastEvent["submissionId"]);
  if (
    !submission ||
    submission["disposition"] !== "started" ||
    submission["terminal"] !== null ||
    submission["execution"] === null
  ) {
    throw new Error("runtime snapshot omitted its latest ready submission");
  }
  const execution = object(submission["execution"]);
  const offeredExecution = object(lastEvent["execution"]);
  if (
    !["profileId", "runId", "generation", "configRevision"].every(
      (key) => execution[key] === offeredExecution[key],
    )
  ) {
    throw new Error("runtime snapshot ready execution differs from its latest acceptance");
  }
  if (execution["profileId"] !== object(snapshot["profile"])["id"]) {
    throw new Error("runtime execution does not match its selected profile");
  }
  return execution;
}

export function identityOf(snapshot: ControlObject): EventHistoryIdentity {
  const identity = object(latestOf(projectionOf(snapshot))["identity"]);
  const { runtimeId, historyId, sessionId } = identity;
  if (
    typeof runtimeId !== "string" ||
    typeof historyId !== "string" ||
    typeof sessionId !== "string"
  ) {
    throw new Error("runtime event omitted its history identity");
  }
  return { runtimeId, historyId, sessionId };
}
