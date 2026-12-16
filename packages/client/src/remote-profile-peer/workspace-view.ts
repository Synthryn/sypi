import { replayEventProjection } from "../../../protocol/src/event-projection.ts";
import {
  parseTodoPhases,
  parseAskRequest,
  parseJobSnapshot,
} from "../../../protocol/src/event-decode.ts";
import { parsePrivateNextDestination } from "../../../protocol/src/provider-destination.ts";
import type { RuntimeClientSnapshot } from "../snapshot.ts";
import type { RemoteWorkspaceSnapshot } from "../remote-profile-peer.ts";
import { controlValue, resultObject, text } from "./wire.ts";
import { transcriptEntries } from "./profile-wire.ts";
import { privateRuntimeQueue, privateRuntimeActiveStop } from "./queue-wire.ts";
import { privateRuntimeApproval } from "./approval-wire.ts";
import type { CachedProfileView } from "./peer-state.ts";
import type { PeerContext } from "./peer-context.ts";

export function installWorkspaceView(ctx: PeerContext): void {
  ctx.workspace = workspace;
  ctx.current = current;

  function workspace(value: unknown): RemoteWorkspaceSnapshot {
    ctx.assertReplyFence(value);
    const snapshot = resultObject(value);
    const profile = resultObject(snapshot["profile"]);
    const session = resultObject(snapshot["session"]);
    if (
      !text(session["id"]) ||
      session["homeProfileId"] !== profile["id"] ||
      !text(snapshot["frame"]) ||
      !text(profile["id"]) ||
      !text(profile["label"]) ||
      !text(snapshot["providerLabel"])
    )
      throw new Error("private runtime returned an invalid session snapshot");
    const snapshotFrame = new TextEncoder().encode(snapshot["frame"]);
    const replay = replayEventProjection(snapshotFrame, []);
    if (replay.status !== "applied" || replay.projection.identity.sessionId !== session["id"])
      throw new Error("private runtime returned an invalid session projection");
    const todos =
      snapshot["todos"] === undefined
        ? undefined
        : parseTodoPhases(controlValue(snapshot["todos"]));
    if (snapshot["todos"] !== undefined && todos === undefined)
      throw new Error("private runtime returned an invalid todo list");
    const askValues = snapshot["asks"];
    const asks = (Array.isArray(askValues) ? askValues : []).map((entry) => {
      const request = parseAskRequest(controlValue(entry));
      if (!request) throw new Error("private runtime returned an invalid question");
      const {
        askId,
        callId,
        mode,
        question,
        options,
        recommended,
        deadline,
        timeoutAnswersNothing,
        origin,
        change,
      } = request;
      return {
        askId,
        callId,
        mode,
        question,
        options,
        recommended,
        deadline,
        ...(timeoutAnswersNothing ? { timeoutAnswersNothing } : {}),
        ...(origin ? { origin } : {}),
        ...(change ? { change } : {}),
      };
    });
    const jobs = (Array.isArray(snapshot["jobs"]) ? snapshot["jobs"] : []).map((entry) => {
      const job = parseJobSnapshot(controlValue(entry));
      if (!job) throw new Error("private runtime returned an invalid background job");
      return job;
    });
    const runtime: RuntimeClientSnapshot = {
      connection: "connected",
      profile: { id: profile["id"], label: profile["label"] },
      session: sessionOf(session, profile["id"]),
      projection: replay.projection,
      transcript: transcriptEntries(snapshot["transcript"]),
      ...(snapshot["queue"] === undefined ? {} : { queue: privateRuntimeQueue(snapshot["queue"]) }),
      ...(todos === undefined ? {} : { todos }),
      ...(asks.length === 0 ? {} : { asks }),
      ...(jobs.length === 0 ? {} : { jobs }),
      ...(text(snapshot["selectionRevision"])
        ? { selectionRevision: snapshot["selectionRevision"] }
        : {}),
    };
    const pendingApproval = privateRuntimeApproval(snapshot["pendingApproval"]);
    const activeStop = privateRuntimeActiveStop(snapshot["activeStop"]);
    const nextDestination = parsePrivateNextDestination(snapshot["nextDestination"], profile["id"]);
    const saved = ctx.acceptSaved(snapshot, profile["id"], ctx.savedCuts.get(snapshot));
    if (text(snapshot["selectionRevision"]))
      ctx.selectionTokens.set(profile["id"], snapshot["selectionRevision"]);
    else ctx.selectionTokens.delete(profile["id"]);
    const cached = ctx.views.get(profile["id"]);
    if (cached) {
      ctx.views.set(
        profile["id"],
        Object.freeze({ ...cached, nextDestination: nextDestination ?? null }),
      );
    }
    ctx.selectedProfileId = profile["id"];
    ctx.selectedSession = runtime.session;
    ctx.sessionDestination = nextDestination;
    ctx.selectionGeneration++;
    ctx.updateProfiles(snapshot["profiles"]);
    ctx.recordedSessionFilterScope = {
      runtimeId: replay.projection.identity.runtimeId,
      historyId: replay.projection.identity.historyId,
    };
    return {
      ...(snapshot["onboarding"] === "first-run" || snapshot["onboarding"] === "profile-deleted"
        ? { onboarding: snapshot["onboarding"] }
        : {}),
      snapshotFrame,
      savedSidebar: saved,
      runtime,
      profiles: ctx.profiles,
      providerLabel: snapshot["providerLabel"],
      ...(nextDestination === undefined ? {} : { nextDestination }),
      ...(activeStop === undefined ? {} : { activeStop }),
      ...(pendingApproval === undefined ? {} : { pendingApproval }),
    };
  }

  function current(profileId: string): CachedProfileView {
    const view = ctx.views.get(profileId);
    if (!view) throw new Error("profile projection is not loaded");
    return view;
  }
}

function sessionOf(
  session: Record<string, unknown>,
  homeProfileId: string,
): RuntimeClientSnapshot["session"] {
  const model = session["model"];
  if (!text(session["id"])) throw new Error("private runtime returned an invalid session");
  const cwd = text(session["cwd"]) ? { cwd: session["cwd"] } : {};
  if (model === undefined) return { id: session["id"], homeProfileId, ...cwd };
  const choice = resultObject(model);
  if (
    !text(choice["credentialReference"]) ||
    !text(choice["modelReference"]) ||
    (choice["modelControls"] !== undefined && typeof choice["modelControls"] !== "string")
  )
    throw new Error("private runtime returned an invalid session model");
  return {
    id: session["id"],
    homeProfileId,
    ...cwd,
    model: {
      credentialReference: choice["credentialReference"],
      modelReference: choice["modelReference"],
      ...(choice["modelControls"] === undefined ? {} : { modelControls: choice["modelControls"] }),
    },
  };
}
