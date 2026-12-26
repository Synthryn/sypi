import { withSessionModel, type SessionModel } from "./session-state.ts";
import { createHash } from "node:crypto";
import { parseControlFrame, type ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  JournalConflictError,
  type Journal,
  type JournalQueueState,
  type JournalScope,
  type JournalSubmission,
  type JournalFrozenSelection,
} from "../storage/journal.ts";
import type { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileAdmissionSnapshot } from "../profiles/drafts/types.ts";
import type { SkillSettingsSnapshot } from "../skills/settings.ts";
import type { GenerationLease, PluginGenerationRegistry } from "../plugins/generations.ts";

export interface RuntimeSubmissionInput {
  readonly scope: JournalScope;
  readonly profileId: string;
  readonly message: ControlValue;
  readonly selectionRevision?: string;
  readonly currentSelectionRevision?: string;
  /** Trusted nonsecret account, workspace and capability-generation references. */
  readonly selectionReferences?: Readonly<Record<string, string>>;
  /** The session's own model, applied over the admitted profile's binding. */
  readonly sessionModel?: SessionModel;
}

export interface AcceptedRuntimeSubmission {
  readonly scope: JournalScope;
  readonly profileId: string;
  readonly message: ControlValue;
  readonly profile: ProfileAdmissionSnapshot;
  readonly skillSettingsSnapshot?: SkillSettingsSnapshot;
  readonly receipt: JournalSubmission;
  readonly sequence: string;
  readonly frozenSelection?: JournalFrozenSelection;
  readonly generationLease?: GenerationLease;
}

export type RuntimeSubmissionAdmissionResult =
  | {
      /** A repeated submission whose turn ended: its first answer. */
      readonly status: "finished";
      readonly sequence: string;
      readonly state: JournalQueueState;
    }
  | { readonly status: "admitted"; readonly admission: AcceptedRuntimeSubmission }
  | {
      readonly status: "reconciliation-required";
      readonly reason: "snapshot-unavailable";
      readonly receipt: JournalSubmission;
      readonly sequence: string;
    }
  | { readonly status: "conflict"; readonly reason: "payload-mismatch" }
  | {
      readonly status: "conflict";
      readonly reason: "profile-revision";
      readonly changedProfileIds: readonly string[];
    }
  | { readonly status: "invalid"; readonly error: string };

interface Entry {
  readonly fingerprint: string;
  readonly scope: JournalScope;
  readonly profileId: string;
  readonly message: ControlValue;
  readonly payload: ControlValue;
  readonly profile?: ProfileAdmissionSnapshot;
  readonly selectionRevision?: string;
  readonly selectionReferences?: Readonly<Record<string, string>>;
  readonly skillSettingsSnapshot?: SkillSettingsSnapshot;
  frozenSelection?: JournalFrozenSelection;
  generationLease?: GenerationLease;
  pending: Promise<RuntimeSubmissionAdmissionResult> | undefined;
  result: RuntimeSubmissionAdmissionResult | undefined;
}

interface Finished {
  readonly fingerprint: string;
  readonly result: Extract<RuntimeSubmissionAdmissionResult, { readonly status: "finished" }>;
}

type JournalAdmission = Awaited<ReturnType<Journal["admit"]>>;

function freezeTree<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeTree(child);
  return Object.freeze(value);
}

function freezeValue(value: ControlValue): ControlValue {
  let json: string | undefined;
  try {
    json = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "number" && !Number.isFinite(item))
        throw new TypeError("journal payload numbers must be finite");
      return item;
    });
  } catch {
    throw new TypeError("journal payload must be JSON-compatible");
  }
  if (json === undefined) throw new TypeError("journal payload must be JSON-compatible");
  return freezeTree(parseControlFrame(new TextEncoder().encode(`${json}\n`)).value);
}

function fingerprint(value: ControlValue): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("journal payload must be JSON-compatible");
  const { logicalIdentity } = parseControlFrame(new TextEncoder().encode(`${json}\n`));
  return createHash("sha256").update(logicalIdentity).digest("hex");
}

function freezeScope(scope: JournalScope): JournalScope {
  const values = [
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
  ];
  if (
    values.some((value) => typeof value !== "string" || value.length === 0 || value.length > 256)
  ) {
    throw new TypeError("journal identity fields must be non-empty strings up to 256 characters");
  }
  return Object.freeze({
    identity: Object.freeze({ ...scope.identity }),
    clientId: scope.clientId,
    submissionId: scope.submissionId,
  });
}

function entryKey(scope: JournalScope): string {
  return JSON.stringify([
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
  ]);
}

function conflict(): RuntimeSubmissionAdmissionResult {
  return Object.freeze({ status: "conflict", reason: "payload-mismatch" });
}

function reconciliation(transition: JournalAdmission): RuntimeSubmissionAdmissionResult {
  return Object.freeze({
    status: "reconciliation-required",
    reason: "snapshot-unavailable",
    receipt: freezeTree(transition.submission),
    sequence: transition.sequence,
  });
}

/** Internal admission seam; it does not authorize or execute effects. */
export class RuntimeSubmissionAdmission {
  readonly #profiles: ProfileDraftCatalog;
  readonly #journal: Journal;
  readonly #generations:
    | PluginGenerationRegistry
    | (() => PluginGenerationRegistry | undefined)
    | undefined;
  readonly #captureExecution:
    | ((
        profile: ProfileAdmissionSnapshot,
        settings?: SkillSettingsSnapshot,
        generation?: GenerationLease,
      ) => Promise<ControlValue>)
    | undefined;
  // Entries live as long as this runtime instance and are not bounded.
  readonly #entries = new Map<string, Entry>();
  /** What stays of an admission whose turn ended: enough to answer the same submission again. */
  readonly #finished = new Map<string, Finished>();

  constructor(input: {
    readonly profiles: ProfileDraftCatalog;
    readonly journal: Journal;
    readonly generations?: PluginGenerationRegistry | (() => PluginGenerationRegistry | undefined);
    readonly captureExecution?: (
      profile: ProfileAdmissionSnapshot,
      settings?: SkillSettingsSnapshot,
      generation?: GenerationLease,
    ) => Promise<ControlValue>;
  }) {
    this.#profiles = input.profiles;
    this.#journal = input.journal;
    this.#captureExecution = input.captureExecution;
    this.#generations = input.generations;
  }

  admit(
    input: RuntimeSubmissionInput,
    profileDraftClientId = input.scope.clientId,
    skillSettingsSnapshot?: SkillSettingsSnapshot,
    capturedProfile?: ProfileAdmissionSnapshot,
  ): Promise<RuntimeSubmissionAdmissionResult> {
    const scope = freezeScope(input.scope);
    if (typeof input.profileId !== "string" || input.profileId.length === 0)
      throw new TypeError("profile id is required");
    const message = freezeValue(input.message);
    if (
      input.selectionRevision !== undefined &&
      (typeof input.selectionRevision !== "string" ||
        !input.selectionRevision ||
        input.selectionRevision.length > 256 ||
        input.selectionRevision.includes("\0"))
    )
      throw new TypeError("selection revision is invalid");
    const payload = freezeValue({
      ...(input.selectionRevision === undefined ? { profileId: input.profileId } : {}),
      message,
      ...(input.selectionRevision === undefined
        ? {}
        : { selectionRevision: input.selectionRevision }),
    });
    const requestFingerprint = fingerprint(payload);
    const key = entryKey(scope);
    const done = this.#finished.get(key);
    if (done)
      return Promise.resolve(done.fingerprint === requestFingerprint ? done.result : conflict());
    const previous = this.#entries.get(key);
    if (previous) {
      if (previous.fingerprint !== requestFingerprint) return Promise.resolve(conflict());
      if (previous.result) return Promise.resolve(previous.result);
      if (previous.pending) return previous.pending;
      return this.#persist(previous);
    }
    if (
      input.selectionRevision !== undefined &&
      input.currentSelectionRevision !== undefined &&
      input.selectionRevision !== input.currentSelectionRevision
    ) {
      return this.#checkPriorReceipt(
        key,
        { fingerprint: requestFingerprint, scope, profileId: input.profileId, message, payload },
        Object.freeze({
          status: "conflict",
          reason: "profile-revision",
          changedProfileIds: [input.profileId],
        }),
      );
    }

    if (
      typeof profileDraftClientId !== "string" ||
      profileDraftClientId.length === 0 ||
      profileDraftClientId.length > 256 ||
      profileDraftClientId.includes("\0")
    ) {
      throw new TypeError("profile draft client id is invalid");
    }
    const admitted = capturedProfile
      ? { status: "admitted" as const, snapshot: freezeTree(structuredClone(capturedProfile)) }
      : this.#profiles.admit(profileDraftClientId, input.profileId);
    const profileAdmission =
      admitted.status === "admitted" && input.sessionModel !== undefined
        ? {
            status: "admitted" as const,
            snapshot: freezeTree({
              ...admitted.snapshot,
              profile: withSessionModel(admitted.snapshot.profile, input.sessionModel),
            }),
          }
        : admitted;
    if (profileAdmission.status !== "admitted") {
      const rejected: RuntimeSubmissionAdmissionResult =
        profileAdmission.status === "conflict"
          ? Object.freeze({
              status: "conflict",
              reason: "profile-revision",
              changedProfileIds: profileAdmission.changedProfileIds,
            })
          : Object.freeze({ status: "invalid", error: profileAdmission.error });
      return this.#checkPriorReceipt(
        key,
        { fingerprint: requestFingerprint, scope, profileId: input.profileId, message, payload },
        rejected,
      );
    }

    const entry: Entry = {
      fingerprint: requestFingerprint,
      scope,
      profileId: input.profileId,
      message,
      payload,
      profile: profileAdmission.snapshot,
      ...(input.selectionReferences === undefined
        ? {}
        : {
            selectionReferences: Object.freeze({ ...input.selectionReferences }),
          }),
      ...(input.selectionRevision === undefined
        ? {}
        : { selectionRevision: input.selectionRevision }),
      ...(skillSettingsSnapshot === undefined ? {} : { skillSettingsSnapshot }),
      pending: undefined,
      result: undefined,
    };
    const lease = this.#acquireLease(scope);
    if (lease) entry.generationLease = lease;
    this.#entries.set(key, entry);
    return this.#persist(entry);
  }

  /** Releases the message, profile and tools of an ended turn. */
  forget(scope: JournalScope): void {
    const key = entryKey(scope);
    const entry = this.#entries.get(key);
    if (entry?.result?.status !== "admitted") return;
    const { sequence, receipt } = entry.result.admission;
    this.#entries.delete(key);
    this.#finished.set(key, {
      fingerprint: entry.fingerprint,
      result: Object.freeze({
        status: "finished",
        sequence,
        state: receipt.queue?.state ?? "running",
      }),
    });
  }

  /** Explicit trusted Resume only; ordinary retries never reauthorize or replay work. */
  async rehydrate(
    scope: JournalScope,
    revalidate: (selection: JournalFrozenSelection) => Promise<string | undefined>,
  ): Promise<RuntimeSubmissionAdmissionResult> {
    const receipt = await this.#journal.readSubmission(freezeScope(scope));
    const queue = receipt?.queue;
    const frozen = queue?.enqueue.frozenSelection;
    if (!receipt || !queue || queue.state !== "suspended" || !frozen)
      return { status: "invalid", error: "frozen suspended selection is unavailable" };
    if (!this.#profiles.getEditorState(scope.clientId, queue.enqueue.profileId))
      return { status: "invalid", error: "admitted profile was deleted or is unavailable" };
    let error: string | undefined;
    try {
      error = await revalidate(frozen);
    } catch {
      error = "frozen selection authority is unavailable";
    }
    if (error) return { status: "invalid", error };
    const generationLease = this.#acquireLease(scope);
    return {
      status: "admitted",
      admission: freezeTree({
        scope: receipt.scope,
        profileId: queue.enqueue.profileId,
        message: queue.enqueue.message,
        profile: frozen.profile,
        ...(frozen.skillSettingsSnapshot === undefined
          ? {}
          : { skillSettingsSnapshot: frozen.skillSettingsSnapshot }),
        frozenSelection: frozen,
        receipt,
        sequence: queue.admissionSequence,
        ...(generationLease ? { generationLease } : {}),
      }),
    };
  }

  #acquireLease(scope: JournalScope): GenerationLease | undefined {
    const generations =
      typeof this.#generations === "function" ? this.#generations() : this.#generations;
    return generations?.acquire(
      generations.current().graph.revision,
      "queued-work",
      JSON.stringify(scope),
    );
  }

  #persist(entry: Entry): Promise<RuntimeSubmissionAdmissionResult> {
    if (!entry.generationLease && entry.profile) {
      const lease = this.#acquireLease(entry.scope);
      if (lease) entry.generationLease = lease;
    }
    const pending = Promise.resolve()
      .then(async () => {
        if (!entry.frozenSelection && entry.profile) {
          entry.frozenSelection = freezeTree({
            profile: entry.profile,
            ...(entry.skillSettingsSnapshot === undefined
              ? {}
              : { skillSettingsSnapshot: entry.skillSettingsSnapshot }),
            ...(this.#captureExecution === undefined
              ? {}
              : {
                  execution: await this.#captureExecution(
                    entry.profile,
                    entry.skillSettingsSnapshot,
                    entry.generationLease,
                  ),
                }),
          });
        }
        return entry.frozenSelection;
      })
      .then(() =>
        this.#journal.admit({
          scope: entry.scope,
          payload: entry.payload,
          ...(entry.selectionRevision === undefined
            ? {}
            : {
                enqueue: {
                  profileId: entry.profileId,
                  message: entry.message,
                  selectionRevision: entry.selectionRevision,
                  references: { ...entry.selectionReferences },
                  profileRevisions: Object.fromEntries(
                    (entry.profile?.revisions ?? []).map((revision) => [
                      revision.profileId,
                      revision.status === "available" ? revision.revision : revision.status,
                    ]),
                  ),
                  ...(entry.frozenSelection === undefined
                    ? {}
                    : { frozenSelection: entry.frozenSelection }),
                },
              }),
        }),
      )
      .then((transition): RuntimeSubmissionAdmissionResult => {
        const result =
          transition.created && entry.profile
            ? Object.freeze({
                status: "admitted" as const,
                admission: freezeTree({
                  scope: entry.scope,
                  profileId: entry.profileId,
                  message: entry.message,
                  profile: entry.profile,
                  ...(entry.skillSettingsSnapshot === undefined
                    ? {}
                    : { skillSettingsSnapshot: entry.skillSettingsSnapshot }),
                  receipt: transition.submission,
                  sequence: transition.sequence,
                  ...(entry.generationLease ? { generationLease: entry.generationLease } : {}),
                  ...(entry.frozenSelection === undefined
                    ? {}
                    : { frozenSelection: entry.frozenSelection }),
                }),
              })
            : reconciliation(transition);
        if (result.status !== "admitted") entry.generationLease?.release();
        entry.result = result;
        entry.pending = undefined;
        return result;
      })
      .catch((error: unknown) => {
        entry.pending = undefined;
        entry.generationLease?.release();
        delete entry.generationLease;
        delete entry.frozenSelection;
        if (error instanceof JournalConflictError) {
          const result = conflict();
          entry.result = result;
          return result;
        }
        throw error;
      });
    entry.pending = pending;
    return pending;
  }

  #checkPriorReceipt(
    key: string,
    request: Omit<Entry, "pending" | "result">,
    rejected: RuntimeSubmissionAdmissionResult,
  ): Promise<RuntimeSubmissionAdmissionResult> {
    const entry: Entry = { ...request, pending: undefined, result: undefined };
    this.#entries.set(key, entry);
    const pending = Promise.resolve()
      .then(() => this.#journal.readSubmission(entry.scope))
      .then(async (existing) => {
        if (!existing) {
          this.#entries.delete(key);
          return rejected;
        }
        const transition = await this.#journal.admit({
          scope: entry.scope,
          payload: entry.payload,
        });
        const result = reconciliation(transition);
        entry.result = result;
        entry.pending = undefined;
        return result;
      })
      .catch((error: unknown) => {
        entry.pending = undefined;
        if (error instanceof JournalConflictError) {
          const result = conflict();
          entry.result = result;
          return result;
        }
        this.#entries.delete(key);
        throw error;
      });
    entry.pending = pending;
    return pending;
  }
}
