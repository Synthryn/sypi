import type {
  ProfileDraftInstructionsDetachResult,
  ProfileDraftInstructionsFollowResult,
  ProfileDraftInstructionsFreezeResult,
} from "../../../runtime/src/profiles/drafts/types.ts";
import { oneOf, isRecord } from "../../../protocol/src/value-guards.ts";
import { text } from "./wire.ts";

const FOLLOW_REASONS = [
  "missing-source",
  "deleted-source",
  "unavailable-source",
  "identity-mismatch",
  "cycle",
  "invalid-draft",
] as const;

/**
 * The runtime's answer to one follow/freeze/detach edit of a followed profile section. Every
 * section (appearance, auth references, plugin configuration, instructions, Skills) answers with
 * the same shapes, so these types stand for all of them.
 */
function outcome(value: unknown): Record<string, unknown> {
  if (!isRecord(value))
    throw new Error("private runtime returned an invalid profile source result");
  return value;
}

function conflict(fields: Record<string, unknown>) {
  const ids = fields["changedProfileIds"];
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))
    throw new Error("private runtime returned an invalid profile source conflict");
  return { status: "conflict", changedProfileIds: ids } as const;
}

function invalidReport(fields: Record<string, unknown>): string {
  if (!text(fields["error"]))
    throw new Error("private runtime returned an invalid profile source error");
  return fields["error"];
}

export function followResult(value: unknown): ProfileDraftInstructionsFollowResult {
  const fields = outcome(value);
  if (fields["status"] === "updated") return { status: "updated" };
  if (fields["status"] === "conflict") return conflict(fields);
  if (fields["status"] === "invalid" && oneOf(FOLLOW_REASONS, fields["reason"]))
    return { status: "invalid", reason: fields["reason"], error: invalidReport(fields) };
  throw new Error("private runtime returned an invalid profile follow result");
}

export function freezeResult(value: unknown): ProfileDraftInstructionsFreezeResult {
  const fields = outcome(value);
  if (fields["status"] === "frozen") return { status: "frozen" };
  if (fields["status"] === "not-followed") return { status: "not-followed" };
  if (fields["status"] === "conflict") return conflict(fields);
  if (fields["status"] === "invalid") return { status: "invalid", error: invalidReport(fields) };
  throw new Error("private runtime returned an invalid profile freeze result");
}

export function detachResult(value: unknown): ProfileDraftInstructionsDetachResult {
  const fields = outcome(value);
  if (fields["status"] === "detached") return { status: "detached" };
  if (fields["status"] === "not-attached") return { status: "not-attached" };
  if (fields["status"] === "conflict") return conflict(fields);
  if (fields["status"] === "invalid") return { status: "invalid", error: invalidReport(fields) };
  throw new Error("private runtime returned an invalid profile detach result");
}
