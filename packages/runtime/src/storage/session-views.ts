import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import {
  PrivateFileBusyError,
  listPrivateJsonEntries,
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
import { validIdentifier, validSequenceCut, exactKeys } from "./journal/validators.ts";
import { freezeTree } from "./conversation.ts";

const SESSION_VIEW_LIMIT = 4 * 1_048_576;
const MAX_FAILURE_DETAIL = 400;
const STATUSES = new Set([
  "completed",
  "provider-failed",
  "invalid-tool-batch",
  "continuation-required",
  "reconciliation-required",
  "stopped",
]);
/** A failed or stopped reply keeps the text that had arrived. */
const PARTIAL_TEXT = new Set(["stopped", "provider-failed", "reconciliation-required"]);
/** What a view of this status saves. A refused context (a reflected credential) keeps none of it. */
export function keptText(
  status: string,
  reply: string | undefined,
  arrived: string,
): string | undefined {
  if (status === "completed" || status === "stopped") return reply;
  return PARTIAL_TEXT.has(status) && arrived !== "" ? arrived : undefined;
}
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
  | "request-refused"
  /** The two failures a reconciliation view carries: SyPi's own error, or a runtime that died. */
  | "internal-error"
  | "interrupted";
const FAILURES = new Set<string>([
  "no-model-bound",
  "role-unavailable",
  "provider-unauthorized",
  "provider-rate-limited",
  "provider-unreachable",
  "context-unavailable",
  "request-refused",
  "internal-error",
  "interrupted",
]);
const RECONCILIATION_FAILURES = new Set<string>(["internal-error", "interrupted"]);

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
    !isRecord(raw) ||
    !exactKeys(
      raw,
      [...fields, "operationId", "runId", "content"].concat(
        Object.hasOwn(raw, "viewId") ? ["viewId"] : [],
        Object.hasOwn(raw, "kind") ? ["kind"] : [],
      ),
    ) ||
    !fields.every((field) => validIdentifier(raw[field])) ||
    !["operationId", "runId"].every(
      (field) => raw[field] === null || validIdentifier(raw[field]),
    ) ||
    (raw["viewId"] !== undefined && !validIdentifier(raw["viewId"])) ||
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
    !isRecord(raw) ||
    !exactKeys(raw, Object.hasOwn(raw, "title") ? [...keys, "title"] : keys) ||
    (Object.hasOwn(raw, "title") && raw["title"] !== "continuation") ||
    !validIdentifier(raw["id"]) ||
    !validIdentifier(raw["profileId"]) ||
    (raw["submissionId"] !== null && !validIdentifier(raw["submissionId"])) ||
    !Number.isSafeInteger(raw["replaced"]) ||
    (raw["replaced"] as number) < 0 ||
    typeof raw["summary"] !== "string" ||
    raw["summary"].length > MARKER_SUMMARY_LIMIT
  )
    throw new TypeError("saved marker is malformed");
  return raw as unknown as SavedMarker;
}

/** Sessions whose checked views stay in memory; walking every session must not keep them all. */
const LOADED_SESSIONS = 4;

interface LoadedView {
  readonly stamp: string;
  readonly view: SavedSessionView;
}

interface DraftScope {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly submissionId: string;
}

interface SessionViewStoreOptions {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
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

function draftPath(
  directory: string,
  identity: EventHistoryIdentity,
  clientId: string,
  submissionId: string,
): string {
  return viewPath(directory, identity, clientId, submissionId).replace(/\.json$/u, ".draft.json");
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
    !validIdentifier(input.identity.runtimeId) ||
    !validIdentifier(input.identity.historyId) ||
    !validIdentifier(input.identity.sessionId) ||
    !validIdentifier(input.clientId) ||
    !validIdentifier(input.submissionId) ||
    !validIdentifier(input.profileId) ||
    !validSequenceCut(input.sequence) ||
    !STATUSES.has(input.status)
  ) {
    throw new TypeError("saved session view identity is invalid");
  }
  if (input.status === "completed") {
    if (typeof input.text !== "string") throw new TypeError("completed session view requires text");
  } else if (input.text !== undefined && !PARTIAL_TEXT.has(input.status)) {
    // Only completed text, or the partial text of a stopped or failed reply, is saved.
    throw new TypeError("incomplete session view cannot contain completed text");
  }
  if (
    input.failure !== undefined &&
    (input.status !==
      (RECONCILIATION_FAILURES.has(input.failure)
        ? "reconciliation-required"
        : "provider-failed") ||
      !FAILURES.has(input.failure))
  )
    throw new TypeError("saved session view failure is invalid");
  if (
    input.detail !== undefined &&
    ((input.status !== "provider-failed" && input.failure !== "internal-error") ||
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
    !validSequenceCut(submission.admissionSequence) ||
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
      !validIdentifier(effect.effectId) ||
      effectIds.has(effect.effectId) ||
      !validSequenceCut(effect.intentSequence) ||
      (effect.resultSequence !== null && !validSequenceCut(effect.resultSequence)) ||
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
    !isRecord(raw) ||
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
    !isRecord(raw["identity"]) ||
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
      !isRecord(effect) ||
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
  /**
   * Every turn lists a session's views several times; a file whose `lstat` is unchanged is not read
   * and checked again. The file stays the truth: any writer replaces it, which changes the stamp.
   */
  readonly #loaded = new Map<string, ReadonlyMap<string, LoadedView>>();
  /** Drafts this process is writing: their replies may still be arriving. */
  readonly #drafting = new Set<string>();

  constructor(options: SessionViewStoreOptions) {
    this.#directory = openPrivateSubdirectory(
      options.stateDirectory,
      options.workspaceDirectory,
      "session-views",
    );
  }

  private contributionPath(identity: EventHistoryIdentity): string {
    if (![identity.runtimeId, identity.historyId, identity.sessionId].every(validIdentifier))
      throw new TypeError("session contribution identity is invalid");
    return join(this.#directory, `${digest(sessionKey(identity))}-contributions.json`);
  }

  private markerPath(identity: EventHistoryIdentity): string {
    if (![identity.runtimeId, identity.historyId, identity.sessionId].every(validIdentifier))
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
      !isRecord(raw) ||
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
      !isRecord(raw) ||
      !exactKeys(raw, ["identity", "contributions"]) ||
      !isRecord(raw["identity"]) ||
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
        // A saved reply has no use for the draft of it.
        this.dropDraft(view);
        return "saved";
      });
    } catch (error) {
      if (error instanceof PrivateFileBusyError) return "conflict";
      throw error;
    }
  }

  /** The streamed text of a reply that has no saved view yet; see `replyDraft`. */
  saveDraft(scope: DraftScope, profileId: string, text: string): void {
    const { identity, clientId, submissionId } = scope;
    const path = draftPath(this.#directory, identity, clientId, submissionId);
    this.#drafting.add(path);
    writePrivateJsonAtomic(
      path,
      { scope: { identity, clientId, submissionId }, profileId, text },
      SESSION_VIEW_LIMIT,
    );
  }

  dropDraft({ identity, clientId, submissionId }: DraftScope): void {
    const path = draftPath(this.#directory, identity, clientId, submissionId);
    this.#drafting.delete(path);
    rmSync(path, { force: true });
  }

  /** The draft a runtime that died left behind; this process's own are not offered. */
  readDraft(scope: DraftScope): { profileId: string; text: string } | undefined {
    const path = draftPath(this.#directory, scope.identity, scope.clientId, scope.submissionId);
    if (this.#drafting.has(path)) return undefined;
    let raw: unknown;
    try {
      raw = readPrivateJson(path, SESSION_VIEW_LIMIT);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
      throw error;
    }
    return isRecord(raw) && validIdentifier(raw["profileId"]) && typeof raw["text"] === "string"
      ? { profileId: raw["profileId"], text: raw["text"] }
      : undefined;
  }

  readSessionView(
    identity: EventHistoryIdentity,
    clientId: string,
    submissionId: string,
  ): SavedSessionView | undefined {
    if (
      ![identity.runtimeId, identity.historyId, identity.sessionId, clientId, submissionId].every(
        validIdentifier,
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

  /** Drops the session loaded longest ago; an erased session keeps nothing. */
  #keep(prefix: string, loaded: ReadonlyMap<string, LoadedView>): void {
    this.#loaded.delete(prefix);
    if (loaded.size === 0) return;
    this.#loaded.set(prefix, loaded);
    for (const oldest of this.#loaded.keys()) {
      if (this.#loaded.size <= LOADED_SESSIONS) return;
      this.#loaded.delete(oldest);
    }
  }

  loadSessionView(identity: EventHistoryIdentity): readonly SavedSessionView[] {
    if (
      !validIdentifier(identity.runtimeId) ||
      !validIdentifier(identity.historyId) ||
      !validIdentifier(identity.sessionId)
    )
      throw new TypeError("session view identity is invalid");
    const prefix = `${digest(sessionKey(identity))}.`;
    const views: SavedSessionView[] = [];
    const previous = this.#loaded.get(prefix);
    const loaded = new Map<string, LoadedView>();
    for (const { path, stat } of listPrivateJsonEntries(this.#directory)) {
      const name = path.split(/[\\/]/u).at(-1) ?? "";
      if (!name.startsWith(prefix) || name.endsWith(".draft.json")) continue;
      const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      const known = previous?.get(path);
      if (known?.stamp === stamp) {
        loaded.set(path, known);
        views.push(known.view);
        continue;
      }
      const raw = readPrivateJson(path, SESSION_VIEW_LIMIT);
      if (raw === undefined) throw new TypeError(`saved session view disappeared: ${path}`);
      const view = validateSavedView(raw, path);
      if (viewPath(this.#directory, view.identity, view.clientId, view.submissionId) !== path)
        throw new TypeError(`saved session view identity does not match its name: ${path}`);
      if (sessionKey(view.identity) !== sessionKey(identity)) continue;
      loaded.set(path, { stamp, view });
      views.push(view);
    }
    this.#keep(prefix, loaded);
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
