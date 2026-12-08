import { parseProviderAuthResult } from "../../../protocol/src/provider-auth-contract.ts";
import { randomUUID } from "node:crypto";
import { isDisplayableProviderModelIdentifier } from "../../../protocol/src/provider-destination.ts";
import type { PrivateRuntimeProviderBindingSummary } from "../../../runtime/src/service/application/types.ts";
import type { ResolvedProfile } from "../../../runtime/src/profiles/resolve.ts";
import type {
  RemoteWorkspaceSnapshot,
  RemoteReportedModelCatalogue,
  RemoteProfilePeerWithTransfer,
} from "../remote-profile-peer.ts";
import { resultObject } from "./wire.ts";
import { providerBindingSummaries } from "./profile-wire.ts";
import type { PeerContext } from "./peer-context.ts";

export function providerMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "selectProfile"
  | "createSession"
  | "openSession"
  | "selectedSession"
  | "sessionDestination"
  | "selectSessionModel"
  | "saveSessionModelDefault"
  | "listReportedModels"
  | "providerAuth"
  | "listProviderBindings"
  | "selectProviderBinding"
  | "listProfiles"
  | "getNextDestination"
  | "getSelectionRevision"
  | "profileCommandId"
> {
  const { foreground, workspace, call, cacheView, views, selectionTokens, commandIds } = ctx;
  return {
    async selectProfile(profileId, options): Promise<RemoteWorkspaceSnapshot> {
      const params = options?.whileIdle === true ? { profileId, whileIdle: true } : { profileId };
      return foreground(async () => workspace(await call("client.profile.select", params)));
    },
    async createSession(profileId, options): Promise<RemoteWorkspaceSnapshot> {
      const params = options?.whileIdle === true ? { profileId, whileIdle: true } : { profileId };
      return foreground(async () => workspace(await call("client.session.create", params)));
    },
    async openSession(sessionId, options): Promise<RemoteWorkspaceSnapshot> {
      const params = options?.whileIdle === true ? { sessionId, whileIdle: true } : { sessionId };
      return foreground(async () => workspace(await call("client.session.open", params)));
    },
    selectedSession: () => ctx.selectedSession,
    sessionDestination: () => ctx.sessionDestination,
    async selectSessionModel(
      sessionId,
      credentialReference,
      modelReference,
      controls,
    ): Promise<RemoteWorkspaceSnapshot> {
      return foreground(async () =>
        workspace(
          await call("client.session.model.select", {
            sessionId,
            credentialReference,
            modelReference,
            ...(controls === undefined ? {} : { controls }),
          }),
        ),
      );
    },
    async saveSessionModelDefault(sessionId): Promise<RemoteWorkspaceSnapshot> {
      return foreground(async () =>
        workspace(await call("client.session.model.default", { sessionId })),
      );
    },
    async listReportedModels(
      credentialReference,
      modelReference,
    ): Promise<RemoteReportedModelCatalogue> {
      const value = resultObject(
        await call("client.provider.models.list", { credentialReference, modelReference }),
      );
      if (
        value["credentialReference"] !== credentialReference ||
        value["modelReference"] !== modelReference
      )
        throw new Error("private runtime returned an invalid model catalogue identity");
      const identity = { credentialReference, modelReference };
      if (value["status"] === "unavailable" && Object.keys(value).length === 3)
        return { ...identity, status: "unavailable" };
      const modelIds = value["modelIds"];
      if (
        value["status"] !== "reported" ||
        value["capabilities"] !== "unknown" ||
        Object.keys(value).length !== 5 ||
        !Array.isArray(modelIds) ||
        modelIds.length > 2_048 ||
        !modelIds.every(isDisplayableProviderModelIdentifier) ||
        new Set(modelIds).size !== modelIds.length
      )
        throw new Error("private runtime returned an invalid model catalogue");
      return { ...identity, status: "reported", modelIds, capabilities: "unknown" };
    },
    async providerAuth(request) {
      return parseProviderAuthResult(await call("client.provider.auth", request));
    },
    async listProviderBindings(): Promise<readonly PrivateRuntimeProviderBindingSummary[]> {
      const result = resultObject(await call("client.profile.providerBindings.list", {}));
      return providerBindingSummaries(result["bindings"]);
    },
    async selectProviderBinding(
      profileId,
      credentialReference,
      modelReference,
      controls,
    ): Promise<ResolvedProfile> {
      return cacheView(
        await call("client.profile.authReferences.select", {
          profileId,
          credentialReference,
          modelReference,
          ...(controls === undefined ? {} : { controls }),
        }),
      ).resolved;
    },
    listProfiles: () => ctx.profiles,
    getNextDestination: (profileId) => views.get(profileId)?.nextDestination,
    getSelectionRevision: (profileId) => selectionTokens.get(profileId),
    profileCommandId(profileId): string {
      let commandId = commandIds.get(profileId);
      if (!commandId) {
        commandId = `profile.select.${randomUUID()}`;
        commandIds.set(profileId, commandId);
      }
      return commandId;
    },
  };
}
