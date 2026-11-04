import { isPluginHostId } from "sypi/sdk/host";
import { captureGoalData, exactGoalObject, isGoalText, type Id } from "../src/protocol.ts";

/**
 * Drive state: which host role runs the goal's steps and which step is in flight. It is stored
 * under its own key (not in the checkpoint envelope) and bound to the envelope by `workflowId`.
 * `roleBindingRevision` is the original-run snapshot: a later profile switch that changes the
 * role binding cannot silently change what runs the goal.
 */
export interface DriveV1 {
  readonly formatVersion: 1;
  readonly workflowId: Id;
  readonly roleId: string;
  readonly roleBindingRevision: string;
  /** Evidence of the host context at the first step; each run supplies its own current revision. */
  readonly originContextRevision: string;
  /** Last step number written ahead of its `child.start`. Numbers are never reused. */
  readonly stepSeq: number;
  /** A step that was started but not yet recorded finished. Never replayed once abandoned. */
  readonly pending: null | { readonly seq: number; readonly delegationKey: string };
}

const KEYS = [
  "formatVersion",
  "workflowId",
  "roleId",
  "roleBindingRevision",
  "originContextRevision",
  "stepSeq",
  "pending",
] as const;

export function captureDrive(value: unknown): DriveV1 {
  const data = captureGoalData(value);
  if (!exactGoalObject(data, KEYS) || data["formatVersion"] !== 1)
    throw new TypeError("invalid goal drive");
  const pending = data["pending"];
  if (
    !isPluginHostId(data["workflowId"]) ||
    !isGoalText(data["roleId"], 256) ||
    !data["roleId"] ||
    !isGoalText(data["roleBindingRevision"], 256) ||
    !isGoalText(data["originContextRevision"], 256) ||
    typeof data["stepSeq"] !== "number" ||
    !Number.isSafeInteger(data["stepSeq"]) ||
    data["stepSeq"] < 0 ||
    !(
      pending === null ||
      (exactGoalObject(pending, ["seq", "delegationKey"]) &&
        Number.isSafeInteger(pending["seq"]) &&
        isGoalText(pending["delegationKey"], 256))
    )
  )
    throw new TypeError("invalid goal drive");
  return data as unknown as DriveV1;
}

/** Deterministic per step: a repeat inside one parent run is deduplicated by the host. */
export function delegationKey(workflowId: string, seq: number): string {
  return `goal:${workflowId}:${String(seq)}`;
}

export type StepVerdict =
  | { readonly kind: "continue" }
  | { readonly kind: "complete" }
  | { readonly kind: "blocked"; readonly reason: string };

/**
 * The child's last non-empty line is `GOAL: continue`, `GOAL: complete` or
 * `GOAL: blocked <reason>`. Anything else is treated as blocked: unclear text never continues.
 */
export function parseStepVerdict(text: string | null): StepVerdict {
  const lines = (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.at(-1) ?? "";
  const match = /^GOAL:\s*(continue|complete|blocked)\b\s*(.*)$/iu.exec(last);
  if (!match) return { kind: "blocked", reason: "child gave no GOAL status line" };
  const kind = (match[1] ?? "").toLowerCase();
  if (kind === "continue") return { kind: "continue" };
  if (kind === "complete") return { kind: "complete" };
  return { kind: "blocked", reason: (match[2] ?? "").slice(0, 200) || "child reported blocked" };
}

export function stepTask(goalText: string, progressNote: string): string {
  return [
    `Goal: ${goalText}`,
    `Progress so far: ${progressNote}`,
    "",
    "Do the next bounded step toward the goal and briefly report what you did.",
    "End your reply with exactly one final line: `GOAL: continue`, `GOAL: complete`, or `GOAL: blocked <reason>`.",
  ]
    .join("\n")
    .slice(0, 16000);
}

/** One line of child text for the checkpoint note; the child's output is untrusted data. */
export function progressLine(seq: number, text: string | null): string {
  const first =
    (text ?? "")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line && !/^GOAL:/iu.test(line)) ?? "no result text";
  // Control characters from a child must not reach the progress panel.
  // oxlint-disable-next-line no-control-regex
  return `Step ${String(seq)}: ${first.replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 300)}`;
}
