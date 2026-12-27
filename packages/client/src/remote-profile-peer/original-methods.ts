import {
  parseContributorReadback,
  type ContributorReadback,
} from "../../../runtime/src/usage/contributors.ts";
import { parseUsageReadback, type UsageReadback } from "../../../runtime/src/usage/reported.ts";
import {
  parseSavedSessionRequests,
  parseSavedSessionRequestPage,
  type SavedSessionRequestPage,
  type SavedSessionRequests,
} from "../../../runtime/src/usage/saved-requests.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { wireParams, resultObject } from "./wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

/** Above any stored result at the largest storage limit a launcher accepts; a larger total is bogus. */
const MAX_ORIGINAL_BYTES = 1024 * 1024 * 1024;

export function originalMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "getSessionOriginal"
  | "getSessionOriginalRange"
  | "pinSessionOriginal"
  | "getSessionOriginalLifetime"
  | "getOriginalRetentionSettings"
  | "setOriginalRetentionSettings"
  | "getSessionContributors"
  | "pageSavedSessionRequests"
  | "getSavedSessionRequests"
  | "getSessionUsage"
> {
  const { call } = ctx;
  return {
    async getSessionOriginal(submissionId: string, effectId: string): Promise<ControlObject> {
      const value = wireParams(
        await call("client.session.original.get", { submissionId, effectId }),
      );
      const captureFields =
        value["captureStatus"] === "partial" && Number.isSafeInteger(value["storageLimitBytes"])
          ? 2
          : 0;
      if (
        (value["status"] === "unavailable" && Object.keys(value).length === 1) ||
        (value["status"] === "expired" && Object.keys(value).length === 1 + captureFields)
      )
        return value;
      const reference = resultObject(value["reference"]);
      if (
        value["status"] !== "available" ||
        Object.keys(value).length !== 6 + captureFields ||
        typeof value["text"] !== "string" ||
        Buffer.byteLength(value["text"], "utf8") > 8192 ||
        typeof value["truncated"] !== "boolean" ||
        typeof value["totalBytes"] !== "number" ||
        !Number.isSafeInteger(value["totalBytes"]) ||
        value["totalBytes"] < Buffer.byteLength(value["text"], "utf8") ||
        Object.keys(reference).length !== 2 ||
        reference["submissionId"] !== submissionId ||
        reference["effectId"] !== effectId ||
        !isRecord(value["origin"])
      )
        throw new Error("private runtime returned invalid retained original");
      return value;
    },
    async getSessionOriginalRange(
      submissionId: string,
      effectId: string,
      offset: number,
      length: number,
    ): Promise<ControlObject> {
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > 8192 ||
        !Number.isSafeInteger(offset + length)
      )
        throw new TypeError("invalid retained-original range");
      const value = wireParams(
        await call("client.session.original.range.get", {
          submissionId,
          effectId,
          offset,
          length,
        }),
      );
      const captureFields =
        value["captureStatus"] === "partial" && Number.isSafeInteger(value["storageLimitBytes"])
          ? 2
          : 0;
      if (
        (value["status"] === "unavailable" && Object.keys(value).length === 1) ||
        (value["status"] === "expired" && Object.keys(value).length === 1 + captureFields)
      )
        return value;
      const reference = resultObject(value["reference"]);
      const base64 = value["base64"];
      const byteLength = value["byteLength"];
      const totalBytes = value["totalBytes"];
      if (
        value["status"] !== "available" ||
        Object.keys(value).length !== 11 + captureFields ||
        value["format"] !== "stored-json" ||
        value["encoding"] !== "base64" ||
        value["offset"] !== offset ||
        typeof base64 !== "string" ||
        base64.length > Math.ceil(length / 3) * 4 ||
        typeof byteLength !== "number" ||
        !Number.isSafeInteger(byteLength) ||
        byteLength < 0 ||
        typeof totalBytes !== "number" ||
        !Number.isSafeInteger(totalBytes) ||
        totalBytes < 2 ||
        totalBytes > MAX_ORIGINAL_BYTES ||
        totalBytes < offset ||
        byteLength !== Math.min(length, totalBytes - offset) ||
        !Number.isSafeInteger(offset + byteLength) ||
        offset + byteLength > totalBytes ||
        (byteLength === 0) !== (offset === totalBytes) ||
        typeof value["partial"] !== "boolean" ||
        typeof value["final"] !== "boolean" ||
        value["partial"] !== (offset !== 0 || offset + byteLength < totalBytes) ||
        value["final"] !== (offset + byteLength === totalBytes) ||
        Object.keys(reference).length !== 2 ||
        reference["submissionId"] !== submissionId ||
        reference["effectId"] !== effectId ||
        !isRecord(value["origin"])
      )
        throw new Error("private runtime returned invalid retained-original range");
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length !== byteLength || bytes.toString("base64") !== base64)
        throw new Error("private runtime returned invalid retained-original range");
      return value;
    },
    async pinSessionOriginal(
      submissionId: string,
      effectId: string,
      pinned: boolean,
    ): Promise<ControlObject> {
      const value = wireParams(
        await call("client.session.original.pin", { submissionId, effectId, pinned }),
      );
      if (
        Object.keys(value).length !== 1 ||
        typeof value["status"] !== "string" ||
        !["pinned", "unpinned", "expired", "unavailable"].includes(value["status"])
      )
        throw new Error("private runtime returned invalid original pin state");
      return value;
    },
    async getSessionOriginalLifetime(
      submissionId: string,
      effectId: string,
    ): Promise<ControlObject> {
      const value = wireParams(
        await call("client.session.original.lifetime.get", { submissionId, effectId }),
      );
      if (
        (value["status"] === "expired" || value["status"] === "unavailable") &&
        Object.keys(value).length === 1
      )
        return value;
      if (
        value["status"] !== "available" ||
        typeof value["pinned"] !== "boolean" ||
        Object.keys(value).length !== 2
      )
        throw new Error("private runtime returned invalid original lifetime");
      return value;
    },
    async getOriginalRetentionSettings() {
      const value = resultObject(await call("client.originals.settings.get", {}));
      if (
        typeof value["revision"] !== "number" ||
        !Number.isSafeInteger(value["revision"]) ||
        value["revision"] < 0 ||
        typeof value["retentionDays"] !== "number" ||
        !Number.isSafeInteger(value["retentionDays"]) ||
        value["retentionDays"] < 1 ||
        value["retentionDays"] > 36500 ||
        Object.keys(value).length !== 2
      )
        throw new Error("private runtime returned invalid original retention settings");
      return {
        revision: value["revision"],
        retentionDays: value["retentionDays"],
      };
    },
    async setOriginalRetentionSettings(
      expectedRevision: number,
      retentionDays: number,
    ): Promise<ControlObject> {
      const value = wireParams(
        await call("client.originals.settings.set", { expectedRevision, retentionDays }),
      );
      if (
        typeof value["status"] !== "string" ||
        !["updated", "conflict"].includes(value["status"]) ||
        typeof value["revision"] !== "number" ||
        !Number.isSafeInteger(value["revision"]) ||
        value["revision"] < 0 ||
        typeof value["retentionDays"] !== "number" ||
        !Number.isSafeInteger(value["retentionDays"]) ||
        value["retentionDays"] < 1 ||
        value["retentionDays"] > 36500 ||
        Object.keys(value).length !== 3
      )
        throw new Error("private runtime returned invalid original retention settings");
      return value;
    },
    async getSessionContributors(
      sessionId: string,
      submissionId: string,
    ): Promise<ContributorReadback> {
      const contributors = parseContributorReadback(
        await call("client.session.contributors.get", { sessionId, submissionId }),
      );
      if (!contributors || contributors.submissionId !== submissionId)
        throw new Error("private runtime returned invalid session contributors");
      return contributors;
    },
    async pageSavedSessionRequests(identity, cursor): Promise<SavedSessionRequestPage> {
      const requested = identity && {
        runtimeId: identity.runtimeId,
        historyId: identity.historyId,
        sessionId: identity.sessionId,
      };
      if (
        !parseSavedSessionRequestPage({
          identity: requested,
          profileId: requested?.sessionId,
          requests: [],
          cursor: cursor ?? "initial",
          nextCursor: null,
          metadataTiming: "current-records",
        })
      )
        throw new TypeError("invalid saved request page selection");
      let value: unknown;
      try {
        value = await call("client.session.usage.requests.page", {
          sessionId: requested.sessionId,
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("saved request pages unavailable");
      }
      const page = parseSavedSessionRequestPage(value);
      if (
        !page ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid saved request page");
      return page;
    },
    async getSavedSessionRequests(sessionId: string): Promise<SavedSessionRequests> {
      const catalog = parseSavedSessionRequests(
        await call("client.session.usage.requests.list", { sessionId }),
      );
      if (!catalog || catalog.identity.sessionId !== sessionId)
        throw new Error("private runtime returned invalid saved session requests");
      return catalog;
    },
    async getSessionUsage(sessionId: string, submissionId: string): Promise<UsageReadback> {
      const usage = parseUsageReadback(
        await call("client.session.usage.get", { sessionId, submissionId }),
      );
      if (!usage || usage.identity.sessionId !== sessionId || usage.submissionId !== submissionId)
        throw new Error("private runtime returned invalid session usage");
      return usage;
    },
  };
}
