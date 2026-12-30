import { parseSubscriptionUsage } from "../../../protocol/src/subscription-usage.ts";
import { modelContextLimits } from "../../../runtime/src/context/capacity.ts";
import { contextSettings } from "../../../runtime/src/profiles/context-settings.ts";
import {
  parsePortableCoreProfile,
  importedCoreProfileSections,
} from "../../../runtime/src/profiles/import-export.ts";
import type {
  PrivateRuntimeProfileSummary,
  PrivateRuntimeProviderBindingSummary,
} from "../../../runtime/src/service/application/types.ts";
import type { ProfileDefinition, ResolvedProfile } from "../../../runtime/src/profiles/resolve.ts";
import type { RuntimeClientSnapshot } from "../snapshot.ts";
import { checkedAs, text, resultObject, wireParams } from "./wire.ts";
import { skillIds } from "./skills-wire.ts";
import { stopIdentifier } from "./queue-wire.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

function profileSummary(value: unknown): PrivateRuntimeProfileSummary {
  if (!isRecord(value) || !text(value["id"]) || !text(value["label"]) || !text(value["revision"])) {
    throw new Error("private runtime returned an invalid profile summary");
  }
  return { id: value["id"], label: value["label"], revision: value["revision"] };
}

export function profileSummaries(value: unknown): readonly PrivateRuntimeProfileSummary[] {
  if (!Array.isArray(value)) throw new Error("private runtime returned an invalid profile list");
  return Object.freeze(value.map(profileSummary));
}

export function providerBindingSummaries(
  value: unknown,
): readonly PrivateRuntimeProviderBindingSummary[] {
  if (!Array.isArray(value) || value.length > 128)
    throw new Error("private runtime returned an invalid provider binding list");
  return Object.freeze(
    value.map((candidate) => {
      if (
        !isRecord(candidate) ||
        Object.keys(candidate).some(
          (key) =>
            ![
              "label",
              "credentialReference",
              "modelReference",
              "contextLimits",
              "family",
              "model",
              "subscriptionUsage",
            ].includes(key),
        ) ||
        (candidate["family"] !== undefined && !text(candidate["family"])) ||
        (candidate["model"] !== undefined && !text(candidate["model"])) ||
        (candidate["subscriptionUsage"] !== undefined &&
          !parseSubscriptionUsage(candidate["subscriptionUsage"])) ||
        !text(candidate["label"]) ||
        !text(candidate["credentialReference"]) ||
        !text(candidate["modelReference"])
      ) {
        throw new Error("private runtime returned an invalid provider binding");
      }
      const subscriptionUsage = parseSubscriptionUsage(candidate["subscriptionUsage"]);
      return Object.freeze({
        label: candidate["label"],
        credentialReference: candidate["credentialReference"],
        modelReference: candidate["modelReference"],
        contextLimits: modelContextLimits(candidate["contextLimits"]),
        ...(typeof candidate["family"] === "string" ? { family: candidate["family"] } : {}),
        ...(typeof candidate["model"] === "string" ? { model: candidate["model"] } : {}),
        ...(subscriptionUsage ? { subscriptionUsage } : {}),
      });
    }),
  );
}

const TRANSCRIPT_KINDS = ["assistant", "user", "tool", "system"] as const;
const TRANSCRIPT_STATUSES = ["completed", "failed", "cancelled", "unknown", "running"] as const;

export function transcriptEntries(value: unknown): RuntimeClientSnapshot["transcript"] {
  // The runtime sends up to 32 saved plugin publications plus a 32-entry conversation window.
  if (!Array.isArray(value) || value.length > 64)
    throw new Error("private runtime returned an invalid transcript");
  return Object.freeze(
    value.map((entry) => {
      if (
        !isRecord(entry) ||
        !text(entry["id"]) ||
        !text(entry["title"]) ||
        typeof entry["content"] !== "string"
      ) {
        throw new Error("private runtime returned an invalid transcript entry");
      }
      const kind = TRANSCRIPT_KINDS.find((candidate) => candidate === entry["kind"]);
      if (kind === undefined)
        throw new Error("private runtime returned an invalid transcript entry");
      const status = TRANSCRIPT_STATUSES.find((candidate) => candidate === entry["status"]);
      if (status === undefined)
        throw new Error("private runtime returned an invalid transcript status");
      const tool = entry["tool"];
      const input = entry["input"];
      const exitCode = entry["exitCode"];
      const durationMs = entry["durationMs"];
      const refused = entry["refused"];
      const noResult = entry["noResult"];
      if (
        (status === "running" && kind !== "tool" && kind !== "assistant") ||
        (tool !== undefined && (!text(tool) || kind !== "tool")) ||
        (input !== undefined && (typeof input !== "string" || kind !== "tool")) ||
        (refused !== undefined && (refused !== true || kind !== "tool")) ||
        (noResult !== undefined && (noResult !== true || kind !== "tool")) ||
        (exitCode !== undefined &&
          (typeof exitCode !== "number" || !Number.isSafeInteger(exitCode) || kind !== "tool")) ||
        (durationMs !== undefined &&
          (typeof durationMs !== "number" ||
            !Number.isSafeInteger(durationMs) ||
            durationMs < 0 ||
            kind !== "tool"))
      )
        throw new Error("private runtime returned invalid transcript tool details");
      const replaced = entry["replaced"];
      if (
        replaced !== undefined &&
        (kind !== "system" ||
          typeof replaced !== "number" ||
          !Number.isSafeInteger(replaced) ||
          replaced < 0)
      )
        throw new Error("private runtime returned an invalid compaction marker");
      const original = entry["original"];
      if (
        original !== undefined &&
        (!isRecord(original) || !text(original["submissionId"]) || !text(original["effectId"]))
      )
        throw new Error("private runtime returned an invalid original reference");
      const reason = entry["reason"];
      if (reason !== undefined && !text(reason))
        throw new Error("private runtime returned an invalid failure reason");
      const canonicalMessage = entry["canonicalMessage"];
      if (canonicalMessage !== undefined && canonicalMessage !== true)
        throw new Error("private runtime returned invalid canonical message metadata");
      if (kind === "user") {
        if (status !== "completed")
          throw new Error("private runtime returned an invalid transcript status");
        return {
          id: entry["id"],
          kind: "user" as const,
          status: "completed" as const,
          title: entry["title"],
          content: entry["content"],
          ...(canonicalMessage === true ? { canonicalMessage: true as const } : {}),
        };
      }
      return {
        id: entry["id"],
        kind,
        status,
        title: entry["title"],
        content: entry["content"],
        ...(replaced === undefined ? {} : { replaced }),
        ...(reason === undefined ? {} : { reason }),
        ...(canonicalMessage === true ? { canonicalMessage: true as const } : {}),
        ...(tool === undefined ? {} : { tool }),
        ...(input === undefined ? {} : { input }),
        ...(refused === true ? { refused: true as const } : {}),
        ...(noResult === true ? { noResult: true as const } : {}),
        ...(exitCode === undefined ? {} : { exitCode }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(isRecord(original)
          ? {
              original: {
                submissionId: String(original["submissionId"]),
                effectId: String(original["effectId"]),
              },
            }
          : {}),
      };
    }),
  );
}

export function resolvedProfile(value: unknown): ResolvedProfile {
  if (!isRecord(value) || !text(value["profileId"]) || !isRecord(value["sections"]))
    throw new Error("private runtime returned an invalid profile projection");
  const sections = value["sections"];
  for (const section of [
    "authReferences",
    "appearance",
    "permissionRequests",
    "pluginConfiguration",
    "instructions",
  ] as const) {
    const candidate = sections[section];
    if (
      !isRecord(candidate) ||
      !isRecord(candidate["values"]) ||
      !isRecord(candidate["provenance"])
    )
      throw new Error("private runtime returned an invalid profile section");
  }
  if (Object.hasOwn(sections, "skills")) {
    const skills = sections["skills"];
    if (!isRecord(skills) || !isRecord(skills["values"]) || !isRecord(skills["provenance"]))
      throw new Error("private runtime returned an invalid Skills profile section");
    if (Object.hasOwn(skills["values"], "selectedSkillIds"))
      skillIds(skills["values"]["selectedSkillIds"]);
  }
  if (Object.hasOwn(sections, "context")) {
    const context = sections["context"];
    if (!isRecord(context) || !isRecord(context["values"]) || !isRecord(context["provenance"]))
      throw new Error("private runtime returned an invalid Context profile section");
    contextSettings(wireParams(context["values"]));
  }
  if (
    !Array.isArray(value["warnings"]) ||
    (value["draftError"] !== undefined && typeof value["draftError"] !== "string")
  ) {
    throw new Error("private runtime returned invalid profile diagnostics");
  }
  // Section contents are checked by per-section parsers that narrow only their own part, not ResolvedProfile.
  return checkedAs<ResolvedProfile>(value);
}

export function importedDefinition(value: unknown): ProfileDefinition {
  const profile = resultObject(value);
  if (
    Object.keys(profile).length !== 4 ||
    !stopIdentifier(profile["id"]) ||
    !stopIdentifier(profile["displayName"]) ||
    !stopIdentifier(profile["revision"])
  )
    throw new Error("invalid imported profile identity");
  const sections = resultObject(profile["sections"]);
  const names = [
    "appearance",
    "instructions",
    "skills",
    "context",
    "authReferences",
    "permissionRequests",
    "pluginConfiguration",
  ];
  if (Object.keys(sections).length !== names.length)
    throw new Error("invalid imported profile sections");
  const values: Record<string, unknown> = {};
  for (const name of names) {
    const section = resultObject(sections[name]);
    const source = resultObject(section["source"]);
    const snapshot = resultObject(source["section"]);
    const portable = ["appearance", "instructions", "skills", "context"].includes(name);
    if (
      Object.keys(section).length !== (portable ? 2 : 1) ||
      Object.keys(source).length !== 2 ||
      source["kind"] !== "snapshot" ||
      Object.keys(snapshot).length !== 2 ||
      Object.keys(resultObject(snapshot["provenance"])).length !== 0 ||
      Object.keys(resultObject(snapshot["values"])).length !== 0
    )
      throw new Error("invalid imported profile snapshot");
    values[name] = portable ? resultObject(section["local"]) : {};
  }
  const document = parsePortableCoreProfile({
    format: "sypi-core-profile",
    version: 1,
    appearance: values["appearance"],
    instructions: values["instructions"],
    skills: values["skills"],
    context: values["context"],
  });
  if (document.skills.selectedSkillIds?.length !== 0)
    throw new Error("invalid imported Skill bindings");
  return {
    id: profile["id"],
    displayName: profile["displayName"],
    revision: profile["revision"],
    sections: importedCoreProfileSections(document),
  };
}

export function definition(value: unknown): ProfileDefinition {
  if (
    !isRecord(value) ||
    !text(value["id"]) ||
    !text(value["displayName"]) ||
    !text(value["revision"]) ||
    !isRecord(value["sections"])
  ) {
    throw new Error("private runtime returned an invalid profile definition");
  }
  // Only the envelope fields are checked here; section contents are the profile layer's.
  return checkedAs<ProfileDefinition>(value);
}
