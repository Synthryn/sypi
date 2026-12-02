import { createHash } from "node:crypto";
import { join } from "node:path";

import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  PrivateFileBusyError,
  listPrivateJsonFiles,
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "./private-files.ts";
import type {
  EffectOutcome,
  JournalEffect,
  JournalSubmission,
  RecoveryState,
} from "./journal/types.ts";

const SESSION_VIEW_LIMIT = 4 * 1_048_576;
const MAX_FAILURE_DETAIL = 400;
const SEQUENCE_PATTERN = /^(?:0|[1-9]\d{0,127})$/u;
const STATUSES = new Set([
  "completed",
  "provider-failed",
  "invalid-tool-batch",
  "continuation-required",
  "reconciliation-required",
  "stopped",
]);
const RECOVERY_STATES = new Set<RecoveryState>([
  "pending",
  "outcome-unknown",
  "completed",
  "terminal",
]);
const EFFECT_OUTCOMES = new Set<EffectOutcome>(["completed", "failed", "cancelled"]);
const EFFECT_RECOVERY = new Set(["outcome-unknown", ...EFFECT_OUTCOMES]);

export type SessionViewFailure =
  | "no-model-bound"
  | "role-unavailable"
  | "provider-unauthorized"
  | "provider-rate-limited"
  | "provider-unreachable"
  | "context-unavailable"
  | "request-refused";
const FAILURES = new Set<string>([
  "no-model-bound",
  "role-unavailable",
  "provider-unauthorized",
  "provider-rate-limited",
  "provider-unreachable",
  "context-unavailable",
  "request-refused",
]);

interface SessionViewInput {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly submissionId: string;
  readonly profileId: string;
  readonly sequence: string;
  readonly status:
    | "completed"
    | "provider-failed"
    | "invalid-tool-batch"
    | "continuation-required"
    | "reconciliation-required"
    | "stopped";
  readonly text?: string;
  /** Allowlisted cause of a `provider-failed` view; never provider text. */
  readonly failure?: SessionViewFailure;
  /** Short, redacted provider status/code/message of a `provider-failed` view. */
  readonly detail?: string;
  readonly journal: JournalSubmission;
}

interface SavedSessionEffectStatus {
  readonly effectId: string;
  readonly intentSequence: string;
  readonly resultSequence: string | null;
  readonly outcome: EffectOutcome | null;
  readonly recovery: JournalEffect["recovery"];
}

export type SavedSessionView = Omit<SessionViewInput, "journal"> & {
  readonly kind: "session-view";
  readonly schemaVersion: 1;
  readonly canonicalSequence: string;
  readonly effectStatus: RecoveryState;
  readonly effects: readonly SavedSessionEffectStatus[];
};

interface SavedContribution {
  readonly deliveryId: string;
  readonly profileId: string;
  readonly pluginOrigin: string;
  readonly pluginId: string;
  readonly packageDigest: string;
  readonly packageVersion: string;
  readonly generation: string;
  readonly configRevision: string;
  readonly operationId: string | null;
  readonly runId: string | null;
  readonly content: string;
  /** The view a panel belongs to; absent for a notice. */
  readonly viewId?: string;
  /** Marks a notice; lines saved before views were tracked have neither this nor a view. */
  readonly kind?: "notice";
}

/**
 * A durable transcript line that is not a message: a compaction that replaced earlier records, or
 * (`title: "continuation"`) a plugin keeping the agent working at the end of a turn.
 */
export interface SavedMarker {
  readonly id: string;
  readonly profileId: string;
  /** The submission whose request compacted; the marker reads just before it. */
  readonly submissionId: string | null;
  readonly replaced: number;
  readonly summary: string;
  /** Absent for a compaction. */
  readonly title?: "continuation";
}

const MARKER_LIMIT = 32;
const MARKER_SUMMARY_LIMIT = 65_536;
const MARKER_FILE_LIMIT = 4_194_304;
const CONTRIBUTION_LIMIT = 32;
const CONTRIBUTION_TEXT_LIMIT = 4096;
const CONTRIBUTION_FILE_LIMIT = 1_048_576;

function contribution(raw: unknown): SavedContribution {
  const fields = [
    "deliveryId",
    "profileId",
    "pluginOrigin",
    "pluginId",
    "packageDigest",
    "packageVersion",
    "generation",
    "configRevision",
  ];
  if (
    !isObject(raw) ||
    !exactKeys(
      raw,
      [...fields, "operationId", "runId", "content"].concat(
        Object.hasOwn(raw, "viewId") ? ["viewId"] : [],
        Object.hasOwn(raw, "kind") ? ["kind"] : [],
      ),
    ) ||
    !fields.every((field) => identifier(raw[field])) ||
    !["operationId", "runId"].every((field) => raw[field] === null || identifier(raw[field])) ||
    (raw["viewId"] !== undefined && !identifier(raw["viewId"])) ||
    (raw["kind"] !== undefined && raw["kind"] !== "notice") ||
    typeof raw["content"] !== "string" ||
    raw["content"].length > CONTRIBUTION_TEXT_LIMIT
  )
    throw new TypeError("saved contribution is malformed");
  return raw as unknown as SavedContribution;
}

/**
 * A republished panel replaces what its view said before: the saved line is the view's latest
 * state, never one line per publication. A line saved before views were tracked (no view, no
 * notice mark) is replaced by the same words. A notice stays, except that the same words from the
 * same plugin replace their earlier copy, so a repeated notice never piles up across launches.
 */
function supersedes(next: SavedContribution, old: SavedContribution): boolean {
  if (next.kind === "notice")
    return (
      old.kind === "notice" &&
      old.profileId === next.profileId &&
      old.pluginOrigin === next.pluginOrigin &&
      old.pluginId === next.pluginId &&
      old.content === next.content
    );
  return (
    next.viewId !== undefined &&
    old.profileId === next.profileId &&
    old.pluginOrigin === next.pluginOrigin &&
    old.pluginId === next.pluginId &&
    (old.viewId !== undefined
      ? old.viewId === next.viewId
      : old.kind === undefined && old.content === next.content)
  );
}

function marker(raw: unknown): SavedMarker {
  const keys = ["id", "profileId", "submissionId", "replaced", "summary"];
  if (
    !isObject(raw) ||
    !exactKeys(raw, Object.hasOwn(raw, "title") ? [...keys, "title"] : keys) ||
    (Object.hasOwn(raw, "title") && raw["title"] !== "continuation") ||
    !identifier(raw["id"]) ||
    !identifier(raw["profileId"]) ||
    (raw["submissionId"] !== null && !identifier(raw["submissionId"])) ||
    !Number.isSafeInteger(raw["replaced"]) ||
    (raw["replaced"] as number) < 0 ||
    typeof raw["summary"] !== "string" ||
    raw["summary"].length > MARKER_SUMMARY_LIMIT
  )
    throw new TypeError("saved marker is malformed");
  return raw as unknown as SavedMarker;
}

interface SessionViewStoreOptions {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function validSequence(value: unknown): value is string {
  return typeof value === "string" && SEQUENCE_PATTERN.test(value);
}

function sessionKey(identity: EventHistoryIdentity): string {
  return JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]);
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function viewPath(
  directory: string,
  identity: EventHistoryIdentity,
  clientId: string,
  submissionId: string,
): string {
  const session = digest(sessionKey(identity));
  const event = digest(JSON.stringify([clientId, submissionId]));
  return join(directory, `${session}.${event}.json`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function allowedKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const allowed = new Set([...required, ...optional]);
  const actual = Object.keys(value);
  return (
    required.every((key) => Object.hasOwn(value, key)) && actual.every((key) => allowed.has(key))
  );
}

function freezeTree<T>(value: T, seen = new Set<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) freezeTree(child, seen);
  return Object.freeze(value);
}

function canonicalSequence(submission: JournalSubmission): string {
  let highest = BigInt(submission.admissionSequence);
  for (const effect of submission.effects) {
    const intent = BigInt(effect.intentSequence);
    if (intent > highest) highest = intent;
    if (effect.resultSequence !== null) {
      const result = BigInt(effect.resultSequence);
      if (result > highest) highest = result;
    }
  }
  return highest.toString();
}

function expectedRecovery(effects: readonly JournalEffect[]): RecoveryState {
  if (effects.length === 0) return "pending";
  if (effects.some((effect) => effect.outcome === null)) return "outcome-unknown";
  return effects.every((effect) => effect.outcome === "completed") ? "completed" : "terminal";
}

function makeSavedView(input: SessionViewInput): SavedSessionView {
  if (
    !identifier(input.identity.runtimeId) ||
    !identifier(input.identity.historyId) ||
    !identifier(input.identity.sessionId) ||
    !identifier(input.clientId) ||
    !identifier(input.submissionId) ||
    !identifier(input.profileId) ||
    !validSequence(input.sequence) ||
    !STATUSES.has(input.status)
  ) {
    throw new TypeError("saved session view identity is invalid");
  }
  if (input.status === "completed") {
    if (typeof input.text !== "string") throw new TypeError("completed session view requires text");
  } else if (input.text !== undefined && input.status !== "stopped") {
    // Only completed text or the partial text retained by a user stop is saved.
    throw new TypeError("incomplete session view cannot contain completed text");
  }
  if (
    input.failure !== undefined &&
    (input.status !== "provider-failed" || !FAILURES.has(input.failure))
  )
    throw new TypeError("saved session view failure is invalid");
  if (
    input.detail !== undefined &&
    (input.status !== "provider-failed" ||
      typeof input.detail !== "string" ||
      input.detail.length === 0 ||
      input.detail.length > MAX_FAILURE_DETAIL)
  )
    throw new TypeError("saved session view failure detail is invalid");
  const submission = input.journal;
  if (
    sessionKey(submission.scope.identity) !== sessionKey(input.identity) ||
    submission.scope.clientId !== input.clientId ||
    submission.scope.submissionId !== input.submissionId ||
    submission.admissionSequence !== input.sequence ||
    !validSequence(submission.admissionSequence) ||
    !RECOVERY_STATES.has(submission.recovery)
  ) {
    throw new TypeError("saved session view does not match its SQLite submission");
  }
  const effectIds = new Set<string>();
  const admissionSequence = BigInt(submission.admissionSequence);
  for (const effect of submission.effects) {
    const intentSequence = BigInt(effect.intentSequence);
    const resultSequence =
      effect.resultSequence === null ? undefined : BigInt(effect.resultSequence);
    if (
      !identifier(effect.effectId) ||
      effectIds.has(effect.effectId) ||
      !validSequence(effect.intentSequence) ||
      (effect.resultSequence !== null && !validSequence(effect.resultSequence)) ||
      (effect.outcome !== null && !EFFECT_OUTCOMES.has(effect.outcome)) ||
      !EFFECT_RECOVERY.has(effect.recovery) ||
      effect.recovery !== (effect.outcome ?? "outcome-unknown") ||
      (effect.outcome === null) !== (effect.resultSequence === null) ||
      intentSequence <= admissionSequence ||
      (resultSequence !== undefined && resultSequence <= intentSequence)
    ) {
      throw new TypeError("saved session view contains an invalid SQLite effect status");
    }
    effectIds.add(effect.effectId);
  }
  if (submission.recovery !== expectedRecovery(submission.effects))
    throw new TypeError("saved session view SQLite recovery status is inconsistent");

  const effects = submission.effects
    .map((effect) => ({
      effectId: effect.effectId,
      intentSequence: effect.intentSequence,
      resultSequence: effect.resultSequence,
      outcome: effect.outcome,
      recovery: effect.recovery,
    }))
    .toSorted((left, right) => left.effectId.localeCompare(right.effectId));
  return freezeTree({
    kind: "session-view" as const,
    schemaVersion: 1 as const,
    identity: { ...input.identity },
    clientId: input.clientId,
    submissionId: input.submissionId,
    profileId: input.profileId,
    sequence: input.sequence,
    status: input.status,
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(input.failure === undefined ? {} : { failure: input.failure }),
    ...(input.detail === undefined ? {} : { detail: input.detail }),
    canonicalSequence: canonicalSequence(submission),
    effectStatus: submission.recovery,
    effects,
  });
}

function validateSavedView(raw: unknown, path: string): SavedSessionView {
  if (
    !isObject(raw) ||
    !allowedKeys(
      raw,
      [
        "kind",
        "schemaVersion",
        "identity",
        "clientId",
        "submissionId",
        "profileId",
        "sequence",
        "status",
        "canonicalSequence",
        "effectStatus",
        "effects",
      ],
      ["text", "failure", "detail"],
    ) ||
    raw["kind"] !== "session-view" ||
    raw["schemaVersion"] !== 1 ||
    !isObject(raw["identity"]) ||
    !exactKeys(raw["identity"], ["runtimeId", "historyId", "sessionId"]) ||
    !Array.isArray(raw["effects"])
  ) {
    throw new TypeError(`saved session view is malformed: ${path}`);
  }
  if (Object.hasOwn(raw, "text") && typeof raw["text"] !== "string")
    throw new TypeError(`saved session view text is malformed: ${path}`);
  const effects = raw["effects"];
  for (const effect of effects) {
    if (
      !isObject(effect) ||
      !exactKeys(effect, ["effectId", "intentSequence", "resultSequence", "outcome", "recovery"])
    ) {
      throw new TypeError(`saved session view effect is malformed: ${path}`);
    }
  }
  const journal: JournalSubmission = {
    scope: {
      identity: raw["identity"] as unknown as EventHistoryIdentity,
      clientId: raw["clientId"] as string,
      submissionId: raw["submissionId"] as string,
    },
    payloadDigest: "view-only",
    admissionSequence: raw["sequence"] as string,
    recovery: raw["effectStatus"] as RecoveryState,
    effects: effects,
  };
  const { text, ...base } = raw as unknown as Omit<SessionViewInput, "journal"> & {
    readonly kind: "session-view";
    readonly schemaVersion: 1;
    readonly canonicalSequence: string;
    readonly effectStatus: RecoveryState;
    readonly effects: readonly SavedSessionEffectStatus[];
  };
  const validated = makeSavedView({
    ...base,
    ...(text === undefined ? {} : { text }),
    journal,
  });
  if (raw["canonicalSequence"] !== validated.canonicalSequence)
    throw new TypeError(`saved session view sequence does not match its effects: ${path}`);
  return validated;
}

export class SessionViewStore {
  readonly #directory: string;

  constructor(options: SessionViewStoreOptions) {
    this.#directory = openPrivateSubdirectory(
      options.stateDirectory,
      options.workspaceDirectory,
      "session-views",
    );
  }

  private contributionPath(identity: EventHistoryIdentity): string {
    if (![identity.runtimeId, identity.historyId, identity.sessionId].every(identifier))
      throw new TypeError("session contribution identity is invalid");
    return join(this.#directory, `${digest(sessionKey(identity))}-contributions.json`);
  }

  private markerPath(identity: EventHistoryIdentity): string {
    if (![identity.runtimeId, identity.historyId, identity.sessionId].every(identifier))
      throw new TypeError("session marker identity is invalid");
    return join(this.#directory, `${digest(sessionKey(identity))}-markers.json`);
  }

  loadMarkers(identity: EventHistoryIdentity): readonly SavedMarker[] {
    let raw: unknown;
    try {
      raw = readPrivateJson(this.markerPath(identity), MARKER_FILE_LIMIT);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return [];
      throw error;
    }
    if (
      !isObject(raw) ||
      !exactKeys(raw, ["identity", "markers"]) ||
      !Array.isArray(raw["markers"]) ||
      raw["markers"].length > MARKER_LIMIT
    )
      return [];
    return raw["markers"].flatMap((item) => {
      try {
        return [marker(item)];
      } catch (error) {
        if (error instanceof TypeError) return [];
        throw error;
      }
    });
  }

  /** Keeps the newest 32 markers of the session; saving one with a known ID replaces it. */
  saveMarker(identity: EventHistoryIdentity, input: SavedMarker): void {
    const captured = marker(input);
    const path = this.markerPath(identity);
    withPrivateFileLock(path, () => {
      const markers = [
        ...this.loadMarkers(identity).filter((item) => item.id !== captured.id),
        captured,
      ].slice(-MARKER_LIMIT);
      writePrivateJsonAtomic(path, { identity: { ...identity }, markers }, MARKER_FILE_LIMIT);
    });
  }

  loadContributions(identity: EventHistoryIdentity): readonly SavedContribution[] {
    const path = this.contributionPath(identity);
    let raw: unknown;
    try {
      raw = readPrivateJson(path, CONTRIBUTION_FILE_LIMIT);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return [];
      throw error;
    }
    if (raw === undefined) return [];
    if (
      !isObject(raw) ||
      !exactKeys(raw, ["identity", "contributions"]) ||
      !isObject(raw["identity"]) ||
      !exactKeys(raw["identity"], ["runtimeId", "historyId", "sessionId"]) ||
      sessionKey(raw["identity"] as unknown as EventHistoryIdentity) !== sessionKey(identity) ||
      !Array.isArray(raw["contributions"]) ||
      raw["contributions"].length > CONTRIBUTION_LIMIT
    )
      return [];
    return raw["contributions"].flatMap((item) => {
      try {
        return [contribution(item)];
      } catch (error) {
        if (error instanceof TypeError) return [];
        throw error;
      }
    });
  }

  saveContribution(identity: EventHistoryIdentity, input: SavedContribution): void {
    // Only allowlisted text/provenance crosses this boundary, never a host occurrence or binding.
    const captured = contribution(input);
    const path = this.contributionPath(identity);
    withPrivateFileLock(path, () => {
      const previous = this.loadContributions(identity);
      const contributions = [
        ...previous.filter(
          (item) => item.deliveryId !== captured.deliveryId && !supersedes(captured, item),
        ),
        captured,
      ].slice(-CONTRIBUTION_LIMIT);
      writePrivateJsonAtomic(
        path,
        { identity: { ...identity }, contributions },
        CONTRIBUTION_FILE_LIMIT,
      );
    });
  }

  saveSessionView(input: SessionViewInput): "saved" | "conflict" {
    const view = makeSavedView(input);
    const path = viewPath(this.#directory, view.identity, view.clientId, view.submissionId);
    try {
      return withPrivateFileLock(path, () => {
        const raw = readPrivateJson(path, SESSION_VIEW_LIMIT);
        if (raw !== undefined) {
          const previous = validateSavedView(raw, path);
          const previousSequence = BigInt(previous.canonicalSequence);
          const nextSequence = BigInt(view.canonicalSequence);
          if (nextSequence < previousSequence) return "conflict";
          if (nextSequence === previousSequence)
            return JSON.stringify(previous) === JSON.stringify(view) ? "saved" : "conflict";
        }
        writePrivateJsonAtomic(path, view, SESSION_VIEW_LIMIT);
        return "saved";
      });
    } catch (error) {
      if (error instanceof PrivateFileBusyError) return "conflict";
      throw error;
    }
  }

  readSessionView(
    identity: EventHistoryIdentity,
    clientId: string,
    submissionId: string,
  ): SavedSessionView | undefined {
    if (
      ![identity.runtimeId, identity.historyId, identity.sessionId, clientId, submissionId].every(
        identifier,
      )
    )
      throw new TypeError("session view identity is invalid");
    const path = viewPath(this.#directory, identity, clientId, submissionId);
    const raw = readPrivateJson(path, SESSION_VIEW_LIMIT);
    if (raw === undefined) return undefined;
    const view = validateSavedView(raw, path);
    if (
      viewPath(this.#directory, view.identity, view.clientId, view.submissionId) !== path ||
      sessionKey(view.identity) !== sessionKey(identity) ||
      view.clientId !== clientId ||
      view.submissionId !== submissionId
    )
      throw new TypeError("saved session view identity does not match its name");
    return view;
  }

  loadSessionView(identity: EventHistoryIdentity): readonly SavedSessionView[] {
    if (
      !identifier(identity.runtimeId) ||
      !identifier(identity.historyId) ||
      !identifier(identity.sessionId)
    )
      throw new TypeError("session view identity is invalid");
    const prefix = `${digest(sessionKey(identity))}.`;
    const views: SavedSessionView[] = [];
    for (const path of listPrivateJsonFiles(this.#directory)) {
      const name = path.split(/[\\/]/u).at(-1) ?? "";
      if (!name.startsWith(prefix)) continue;
      const raw = readPrivateJson(path, SESSION_VIEW_LIMIT);
      if (raw === undefined) throw new TypeError(`saved session view disappeared: ${path}`);
      const view = validateSavedView(raw, path);
      if (viewPath(this.#directory, view.identity, view.clientId, view.submissionId) !== path)
        throw new TypeError(`saved session view identity does not match its name: ${path}`);
      if (sessionKey(view.identity) === sessionKey(identity)) views.push(view);
    }
    views.sort((left, right) => {
      const sequenceOrder =
        BigInt(left.sequence) < BigInt(right.sequence)
          ? -1
          : BigInt(left.sequence) > BigInt(right.sequence)
            ? 1
            : 0;
      return sequenceOrder || left.submissionId.localeCompare(right.submissionId);
    });
    return Object.freeze(views);
  }
}

export function openSessionViewStore(options: SessionViewStoreOptions): SessionViewStore {
  return new SessionViewStore(options);
}
