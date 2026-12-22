import type { PrivateRuntimeCommandState } from "../../../runtime/src/service/application/types.ts";
import type {
  RuntimeCommandResultProjection,
  RuntimeCommandSettingsSummary,
} from "../../../runtime/src/sessions/command-execution.ts";
import { oneOf, isRecord } from "../../../protocol/src/value-guards.ts";
import { text } from "./wire.ts";
import { privateRuntimeCommandApproval } from "./approval-wire.ts";
import { privateRuntimeActiveStop, stopIdentifier } from "./queue-wire.ts";

export function privateRuntimeCommandSettings(value: unknown): RuntimeCommandSettingsSummary {
  if (
    !isRecord(value) ||
    (Object.keys(value).length !== 2 && Object.keys(value).length !== 3) ||
    !Object.hasOwn(value, "mode") ||
    !Object.hasOwn(value, "grants")
  ) {
    throw new Error("private runtime returned invalid command settings");
  }
  if (
    value["mode"] !== "always-ask" &&
    value["mode"] !== "auto-approve" &&
    value["mode"] !== "approve-all"
  ) {
    throw new Error("private runtime returned invalid command approval mode");
  }
  const reviewer = value["reviewer"];
  let normalizedReviewer: RuntimeCommandSettingsSummary["reviewer"];
  if (reviewer !== undefined) {
    if (
      !isRecord(reviewer) ||
      Object.keys(reviewer).length !== 2 ||
      !oneOf(
        ["anthropic-messages", "google-generate-content", "openai-responses"],
        reviewer["provider"],
      ) ||
      !text(reviewer["model"])
    ) {
      throw new Error("private runtime returned invalid command reviewer selection");
    }
    normalizedReviewer = {
      provider: reviewer["provider"],
      model: reviewer["model"],
    };
  }
  const grants = value["grants"];
  if (!Array.isArray(grants) || grants.length > 128) {
    throw new Error("private runtime returned invalid command grant list");
  }
  const normalizedGrants = grants.map((grant) => {
    if (
      !isRecord(grant) ||
      Object.keys(grant).length !== 5 ||
      !text(grant["id"]) ||
      !text(grant["executable"]) ||
      !text(grant["directory"]) ||
      typeof grant["requireUserApproval"] !== "boolean" ||
      typeof grant["revoked"] !== "boolean"
    ) {
      throw new Error("private runtime returned an invalid command grant");
    }
    return Object.freeze({
      id: grant["id"],
      executable: grant["executable"],
      directory: grant["directory"],
      requireUserApproval: grant["requireUserApproval"],
      revoked: grant["revoked"],
    });
  });
  return Object.freeze({
    mode: value["mode"],
    ...(normalizedReviewer === undefined ? {} : { reviewer: Object.freeze(normalizedReviewer) }),
    grants: Object.freeze(normalizedGrants),
  });
}

export function privateRuntimeCommandState(value: unknown): PrivateRuntimeCommandState {
  if (
    !isRecord(value) ||
    Object.keys(value).length < 1 ||
    Object.keys(value).length > 3 ||
    !Object.hasOwn(value, "settings") ||
    Object.keys(value).some(
      (key) => !["settings", "pendingApproval", "activeStop"].includes(key),
    ) ||
    (Object.hasOwn(value, "pendingApproval") && value["pendingApproval"] === null) ||
    (Object.hasOwn(value, "activeStop") && value["activeStop"] === undefined)
  ) {
    throw new Error("private runtime returned invalid command state");
  }
  const settings = privateRuntimeCommandSettings(value["settings"]);
  const pendingApproval = privateRuntimeCommandApproval(value["pendingApproval"]);
  const activeStop =
    value["activeStop"] === null || value["activeStop"] === undefined
      ? undefined
      : privateRuntimeActiveStop(value["activeStop"]);
  return Object.freeze({
    settings,
    ...(pendingApproval === undefined ? {} : { pendingApproval }),
    ...(activeStop === undefined ? {} : { activeStop }),
  });
}

function commandResultOutput(value: unknown): RuntimeCommandResultProjection["stdout"] | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 4 ||
    typeof value["text"] !== "string" ||
    Buffer.byteLength(value["text"], "utf8") > 384 ||
    typeof value["redacted"] !== "boolean" ||
    typeof value["transformed"] !== "boolean" ||
    typeof value["truncated"] !== "boolean"
  ) {
    throw new Error("private runtime returned an invalid command output preview");
  }
  return Object.freeze({
    text: value["text"],
    redacted: value["redacted"],
    transformed: value["transformed"],
    truncated: value["truncated"],
  });
}

type CommandCleanup = NonNullable<RuntimeCommandResultProjection["cleanup"]>;
function assertCommandCleanup(value: unknown): asserts value is CommandCleanup {
  if (!isRecord(value)) throw new Error("private runtime returned invalid command cleanup");
  const signalSent = value["signalSent"];
  if (
    signalSent !== undefined &&
    signalSent !== null &&
    signalSent !== "SIGTERM" &&
    signalSent !== "SIGKILL"
  ) {
    throw new Error("private runtime returned invalid command cleanup signal");
  }
  if (value["status"] === "not_started" && value["scope"] === "none") {
    if (Object.keys(value).length === 2) return;
    if (
      Object.keys(value).length === 6 &&
      value["groupEmpty"] === null &&
      value["stdioClosed"] === true &&
      value["detachedDescendants"] === "not_certified" &&
      signalSent === null
    ) {
      return;
    }
  }
  if (
    Object.keys(value).length === 6 &&
    value["scope"] === "posix-process-group-only" &&
    value["detachedDescendants"] === "not_certified" &&
    (value["status"] === "complete" ||
      value["status"] === "incomplete" ||
      value["status"] === "unknown") &&
    typeof value["stdioClosed"] === "boolean" &&
    ((value["status"] === "complete" && value["groupEmpty"] === true) ||
      (value["status"] === "incomplete" && typeof value["groupEmpty"] === "boolean") ||
      (value["status"] === "unknown" && value["groupEmpty"] === null))
  ) {
    return;
  }
  throw new Error("private runtime returned invalid command cleanup");
}

function commandResultCleanup(value: unknown): CommandCleanup {
  assertCommandCleanup(value);
  // The two-field form (nothing started) is the only one that arrives without its detail fields.
  return Object.keys(value).length === 2 ? Object.freeze({ ...value }) : value;
}
type CommandDecision = NonNullable<RuntimeCommandResultProjection["decision"]>;
function assertCommandDecision(decision: unknown): asserts decision is CommandDecision {
  if (
    !isRecord(decision) ||
    (decision["mode"] !== "always-ask" &&
      decision["mode"] !== "auto-approve" &&
      decision["mode"] !== "approve-all") ||
    (decision["source"] !== "mode" &&
      decision["source"] !== "user" &&
      decision["source"] !== "review")
  ) {
    throw new Error("private runtime returned an invalid command decision");
  }
  const bindingKeys = ["binding", "actionBinding", "contextBinding", "policyBinding"];
  if (
    Object.keys(decision).some(
      (key) => !["mode", "source", ...bindingKeys, "reviewer"].includes(key),
    ) ||
    (Object.keys(decision).length !== 2 &&
      Object.keys(decision).length !== 6 &&
      Object.keys(decision).length !== 7) ||
    (Object.keys(decision).length >= 6 &&
      !bindingKeys.every((key) => stopIdentifier(decision[key])))
  ) {
    throw new Error("private runtime returned invalid command decision bindings");
  }
  const reviewer = decision["reviewer"];
  if (
    reviewer !== undefined &&
    (!isRecord(reviewer) ||
      Object.keys(reviewer).length !== 3 ||
      !text(reviewer["provider"]) ||
      !text(reviewer["model"]) ||
      (reviewer["decision"] !== "allow" && reviewer["decision"] !== "deny"))
  ) {
    throw new Error("private runtime returned an invalid command reviewer receipt");
  }
}

export function privateRuntimeCommandResult(value: unknown): RuntimeCommandResultProjection {
  const required = ["identity", "submissionId", "callId", "execution", "status", "action"];
  const optional = ["reason", "stdout", "stderr", "exitCode", "signal", "cleanup", "decision"];
  if (
    !isRecord(value) ||
    !required.every((key) => Object.hasOwn(value, key)) ||
    Object.keys(value).length < required.length ||
    Object.keys(value).length > required.length + optional.length ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key)) ||
    (value["status"] !== "completed" &&
      value["status"] !== "failed" &&
      value["status"] !== "denied" &&
      value["status"] !== "reconcile")
  ) {
    throw new Error("private runtime returned an invalid command result");
  }
  const identity = value["identity"];
  const execution = value["execution"];
  const action = value["action"];
  if (
    !isRecord(identity) ||
    Object.keys(identity).length !== 3 ||
    !stopIdentifier(identity["runtimeId"]) ||
    !stopIdentifier(identity["historyId"]) ||
    !stopIdentifier(identity["sessionId"]) ||
    !isRecord(execution) ||
    Object.keys(execution).length !== 4 ||
    !stopIdentifier(execution["profileId"]) ||
    !stopIdentifier(execution["runId"]) ||
    !stopIdentifier(execution["generation"]) ||
    !stopIdentifier(execution["configRevision"]) ||
    !stopIdentifier(value["submissionId"]) ||
    !stopIdentifier(value["callId"]) ||
    !isRecord(action) ||
    Object.keys(action).length !== 6 ||
    !text(action["executable"]) ||
    !text(action["cwd"]) ||
    typeof action["redacted"] !== "boolean" ||
    typeof action["truncated"] !== "boolean" ||
    !Array.isArray(action["argv"]) ||
    action["argv"].length > 256 ||
    !action["argv"].every((argument) => typeof argument === "string") ||
    !Array.isArray(action["environment"]) ||
    action["environment"].length > 128 ||
    !action["environment"].every(
      (entry) =>
        isRecord(entry) &&
        Object.keys(entry).length === 2 &&
        text(entry["key"]) &&
        typeof entry["value"] === "string" &&
        Buffer.byteLength(entry["value"], "utf8") <= 8 * 1024,
    ) ||
    Buffer.byteLength(JSON.stringify(action) ?? "", "utf8") > 48 * 1024
  ) {
    throw new Error("private runtime returned an invalid command result target");
  }
  const stdout = commandResultOutput(value["stdout"]);
  const stderr = commandResultOutput(value["stderr"]);
  const cleanup =
    value["cleanup"] === undefined ? undefined : commandResultCleanup(value["cleanup"]);
  const exitCode = value["exitCode"];
  const signal = value["signal"];
  if (
    (exitCode !== undefined &&
      exitCode !== null &&
      (typeof exitCode !== "number" || !Number.isSafeInteger(exitCode))) ||
    (signal !== undefined && signal !== null && !stopIdentifier(signal))
  ) {
    throw new Error("private runtime returned invalid command result status fields");
  }
  const reason = value["reason"];
  if (
    reason !== undefined &&
    reason !== "policy" &&
    reason !== "revoked" &&
    reason !== "approval" &&
    reason !== "stopped" &&
    reason !== "spawn-error" &&
    reason !== "runner-rejected" &&
    reason !== "result-unavailable" &&
    reason !== "prior-effect" &&
    reason !== "outcome-unknown"
  ) {
    throw new Error("private runtime returned an invalid command result reason");
  }
  const decision = value["decision"];
  if (decision !== undefined) assertCommandDecision(decision);
  if (
    (value["status"] === "completed" &&
      (stdout === undefined ||
        stderr === undefined ||
        exitCode === undefined ||
        signal === undefined ||
        cleanup === undefined ||
        decision === undefined)) ||
    (value["status"] === "failed" && reason !== "spawn-error" && reason !== "runner-rejected") ||
    // Mirrors the runtime's denied reasons: the user refused it, or a stop ended it first.
    (value["status"] === "denied" &&
      reason !== "policy" &&
      reason !== "revoked" &&
      reason !== "approval" &&
      reason !== "stopped") ||
    (value["status"] === "reconcile" && reason === undefined)
  ) {
    throw new Error("private runtime returned inconsistent command result fields");
  }
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    }),
    submissionId: value["submissionId"],
    callId: value["callId"],
    execution: Object.freeze({
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    }),
    status: value["status"],
    action: Object.freeze(action),
    ...(reason === undefined ? {} : { reason }),
    ...(stdout === undefined ? {} : { stdout }),
    ...(stderr === undefined ? {} : { stderr }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(signal === undefined ? {} : { signal }),
    ...(cleanup === undefined ? {} : { cleanup }),
    ...(decision === undefined ? {} : { decision }),
  });
}
