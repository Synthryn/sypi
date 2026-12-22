import { isDeepStrictEqual } from "node:util";
import type { StarterOffer } from "../../../runtime/src/service/grants.ts";
import {
  parsePortableCoreProfile,
  parseProfileTransferWarnings,
  type ProfileTransferPreview,
} from "../../../runtime/src/profiles/import-export.ts";
import type {
  ProfileDraftCopyResult,
  ProfileDraftCreateResult,
} from "../../../runtime/src/profiles/drafts/types.ts";
import { resultObject, text } from "./wire.ts";
import { privateOmissions } from "./queue-wire.ts";
import { importedDefinition, definition } from "./profile-wire.ts";
import type {
  RemoteWorkspaceSnapshot,
  RemoteProfilePeerWithTransfer,
} from "../remote-profile-peer.ts";
import { parseProfileGrants } from "./approval-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

function assertStarterOffer(value: unknown, profileId: string): asserts value is StarterOffer {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 8 ||
    value["profileId"] !== profileId ||
    !text(value["id"]) ||
    !text(value["workspaceId"]) ||
    !text(value["incarnation"]) ||
    typeof value["epoch"] !== "number" ||
    !Number.isSafeInteger(value["epoch"]) ||
    value["epoch"] < 0 ||
    !["General", "Review", "Planning"].includes(String(value["starter"])) ||
    !text(value["risk"]) ||
    !Array.isArray(value["selectors"])
  )
    throw new Error("invalid starter offer");
  const expected =
    value["starter"] === "Planning"
      ? []
      : [
          { family: "file", operations: ["read"], resource: { kind: "glob", path: "**" } },
          ...(value["starter"] === "General"
            ? [
                {
                  family: "file",
                  operations: ["write", "edit"],
                  resource: { kind: "glob", path: "src/**" },
                },
              ]
            : []),
        ];
  if (!isDeepStrictEqual(structuredClone(value["selectors"]), expected))
    throw new Error("invalid starter selectors");
}

export function profileLifecycleMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "exportProfile"
  | "previewProfileImport"
  | "importProfile"
  | "createProfile"
  | "deleteProfile"
  | "saveDraftAsCopy"
  | "getStarterOffer"
  | "confirmStarter"
> {
  const { call, updateProfiles, foreground, workspace, views } = ctx;
  return {
    async exportProfile(profileId): Promise<ProfileTransferPreview> {
      const value = resultObject(await call("client.profile.export", { profileId }));
      if (value["status"] !== "exported") throw new Error("invalid profile export result");
      return {
        document: parsePortableCoreProfile(value["document"]),
        warnings: parseProfileTransferWarnings(value["warnings"]),
        omittedPrivateFields: privateOmissions(value["omittedPrivateFields"]),
      };
    },
    async previewProfileImport(document, servers): Promise<ProfileTransferPreview> {
      const value = resultObject(
        await call("client.profile.import.preview", { document, ...(servers ? { servers } : {}) }),
      );
      if (value["status"] !== "ready") throw new Error("invalid profile import preview");
      return {
        document: parsePortableCoreProfile(value["document"]),
        warnings: parseProfileTransferWarnings(value["warnings"]),
        omittedPrivateFields: privateOmissions(value["omittedPrivateFields"]),
      };
    },
    async importProfile(document, displayName, servers) {
      const value = resultObject(
        await call("client.profile.import", {
          document,
          displayName,
          ...(servers ? { servers } : {}),
        }),
      );
      if (value["status"] !== "created") throw new Error("invalid profile import result");
      const profile = importedDefinition(value["profile"]);
      const warnings = parseProfileTransferWarnings(value["warnings"]);
      updateProfiles(value["profiles"]);
      return { profile, warnings };
    },
    async createProfile(displayName, starter): Promise<ProfileDraftCreateResult> {
      const value = resultObject(
        await call("client.profile.create", { displayName, ...(starter ? { starter } : {}) }),
      );
      updateProfiles(value["profiles"]);
      const result = resultObject(value["result"]);
      if (result["status"] === "created")
        return { status: "created", profile: definition(result["profile"]) };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile create result");
    },
    async deleteProfile(profileId): Promise<RemoteWorkspaceSnapshot> {
      return foreground(async () => {
        const value = resultObject(await call("client.profile.delete", { profileId }));
        if (value["deleted"] !== true) throw new Error("profile deletion was not acknowledged");
        const snapshot = workspace(value["snapshot"]);
        views.delete(profileId);
        return snapshot;
      });
    },
    async saveDraftAsCopy(sourceProfileId, displayName): Promise<ProfileDraftCopyResult> {
      const value = resultObject(
        await call("client.profile.copy", { profileId: sourceProfileId, displayName }),
      );
      updateProfiles(value["profiles"]);
      const result = resultObject(value["result"]);
      if (result["status"] === "copied")
        return { status: "copied", profile: definition(result["profile"]) };
      if (result["status"] === "conflict" && Array.isArray(result["changedProfileIds"]))
        return { status: "conflict", changedProfileIds: result["changedProfileIds"] };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile copy result");
    },
    async getStarterOffer(profileId) {
      const value = await call("client.profile.starter.offer", { profileId });
      assertStarterOffer(value, profileId);
      return value;
    },
    async confirmStarter(offer) {
      return parseProfileGrants(
        await call("client.profile.starter.confirm", { offer, confirmed: true }),
        offer.profileId,
      );
    },
  };
}
