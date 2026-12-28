import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { SessionPackResult, SessionUnpackResult } from "../../../protocol/src/session-pack.ts";
import type { Redactor } from "../redaction/redactor.ts";
import { buildPack, placeFiles, readPack } from "../sessions/pack.ts";
import type { ConversationScope, ToolCard } from "../storage/conversation.ts";
import type { PrivateJournal } from "../storage/journal.ts";
import type { SessionViewStore } from "../storage/session-views.ts";
import { readHistoryFile } from "../migration/history/import.ts";
import { toPackedSubmissions } from "../migration/history/packed.ts";
import { finishFork } from "./session-fork.ts";

export interface PackDeps {
  readonly journal: PrivateJournal;
  /** What a stored turn's tool calls show, so the pack carries them as they were drawn. */
  readonly toolCards: (scope: ConversationScope) => Promise<ReadonlyMap<string, ToolCard>>;
  readonly views: SessionViewStore;
  readonly redactor: Redactor;
  readonly stateDirectory: string;
  readonly workspace: string;
  /** The client imported submissions belong to. */
  readonly clientId: string;
  /** Names a profile for the manifest; the id itself never leaves. */
  readonly profileName: (profileId: string) => string;
}

/** Writes `identity`'s session as a pack at `path`; the file is created private and never replaced. */
export async function packSession(
  deps: PackDeps,
  identity: EventHistoryIdentity,
  request: {
    readonly path: string;
    readonly includeFiles: boolean;
    readonly maxBytes: number;
    readonly privateRoots: readonly string[];
    /** The profile the session belongs to; another profile's session is not packed. */
    readonly profileId: string;
  },
): Promise<SessionPackResult> {
  const source = await deps.journal.readSessionPack(identity, request.profileId);
  if (source.submissions.length === 0) throw new Error("this session has no conversation to pack");
  const metadata = await deps.journal.getSessionMetadata(
    { runtimeId: identity.runtimeId, historyId: identity.historyId, clientId: null },
    identity,
  );
  const built = buildPack({
    html: request.path.endsWith(".html"),
    sourceSessionId: identity.sessionId,
    title: metadata?.title ?? null,
    profileName: deps.profileName(source.profileId ?? ""),
    submissions: await Promise.all(
      source.submissions.map(async ({ clientId, submissionId, records }) => ({
        records,
        cards: await deps.toolCards({
          identity,
          clientId,
          submissionId,
          profileId: request.profileId,
        }),
      })),
    ),
    redactor: deps.redactor,
    workspace: deps.workspace,
    privateRoots: [deps.stateDirectory, ...request.privateRoots],
    secretFiles: deps.redactor.secretFilePatterns,
    includeFiles: request.includeFiles,
    maxBytes: request.maxBytes,
    now: new Date(),
  });
  writeFileSync(request.path, built.bytes, { flag: "wx", mode: 0o600 });
  return {
    path: request.path,
    bytes: built.bytes.length,
    messages: built.manifest.messages,
    files: built.manifest.files.length,
    skipped: built.manifest.skipped,
  };
}

/**
 * What the pack at `path` holds and whether this journal already has its session; with `apply`,
 * also copies it into a new session of `profileId` (a fork when the source is already here). Its
 * files go under the state directory's `imports/`, never into the workspace.
 */
export async function unpackSession(
  deps: PackDeps,
  identity: EventHistoryIdentity,
  profileId: string,
  request: { readonly path: string; readonly maxBytes: number; readonly apply: boolean },
): Promise<SessionUnpackResult> {
  if (statSync(request.path).size > request.maxBytes) throw new Error("the pack is too large");
  const pack = readPack(readFileSync(request.path), request.maxBytes);
  const { manifest } = pack;
  const existing = await deps.journal.findPackedSession(identity, manifest.sourceSessionId);
  const summary = {
    sourceSessionId: manifest.sourceSessionId,
    title: manifest.title,
    profile: manifest.profile,
    createdAt: manifest.createdAt,
    messages: manifest.messages,
    files: manifest.files.map(({ path, bytes }) => ({ path, bytes })),
    exists: existing !== undefined,
  };
  if (!request.apply) return summary;
  const sessionId = randomUUID();
  const target = { ...identity, sessionId };
  // Files go down first: when they cannot be written nothing is imported.
  let folder: string | null = null;
  if (pack.files.size > 0) {
    folder = join(deps.stateDirectory, "imports", sessionId);
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      placeFiles(folder, pack.files);
    } catch (error) {
      rmSync(folder, { recursive: true, force: true });
      throw error;
    }
  }
  try {
    const imported = await deps.journal.importSessionPack({
      identity,
      clientId: deps.clientId,
      targetSessionId: sessionId,
      targetProfileId: profileId,
      sourceSessionId: manifest.sourceSessionId,
      createdAt: manifest.createdAt,
      submissions: pack.submissions,
    });
    await finishFork(deps, { profileId }, target, imported, manifest.title ?? undefined);
  } catch (error) {
    if (folder !== null) rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return { ...summary, imported: { sessionId, folder } };
}

/**
 * Copies one conversation file of another product (named by its own shape) into a new session of
 * `profileId`. The file is only read. The copy is an ordinary session whose earlier turns are
 * stored text and tool cards: nothing recorded in it is executed again, and a continued turn
 * starts from that text. Without `apply` it only reports what the file holds.
 */
export async function importHistorySession(
  deps: PackDeps,
  identity: EventHistoryIdentity,
  profileId: string,
  request: { readonly path: string; readonly maxBytes: number; readonly apply: boolean },
): Promise<SessionUnpackResult> {
  const { session, sha256 } = await readHistoryFile(request.path, request.maxBytes);
  const submissions = toPackedSubmissions(session);
  if (submissions.length === 0) throw new Error("No importable conversation records were found");
  const sourceSessionId = `history:${session.product}:${session.sourceSessionId ?? sha256}`;
  const first = session.nodes
    .find((node) => node.role === "user")
    ?.parts.find((part) => part.kind === "text");
  const title =
    first?.kind === "text"
      ? (first.text
          .split("\n")
          .find((line) => line.trim() !== "")
          ?.trim()
          .slice(0, 80) ?? null)
      : null;
  const createdAt = session.startedAt ?? new Date().toISOString();
  const existing = await deps.journal.findPackedSession(identity, sourceSessionId);
  const summary = {
    sourceSessionId,
    title,
    profile: deps.profileName(profileId),
    createdAt,
    messages: submissions.reduce((count, turn) => count + turn.records.length, 0),
    files: [],
    exists: existing !== undefined,
  };
  if (!request.apply) return summary;
  const sessionId = randomUUID();
  const imported = await deps.journal.importSessionPack({
    identity,
    clientId: deps.clientId,
    targetSessionId: sessionId,
    targetProfileId: profileId,
    sourceSessionId,
    createdAt,
    submissions,
  });
  await finishFork(deps, { profileId }, { ...identity, sessionId }, imported, title ?? undefined);
  return { ...summary, imported: { sessionId, folder: null } };
}
