import { validateSidebarLayout } from "../appearance-settings.ts";
import {
  type PrivateProfileDraftGuard,
  type PrivateSavedSidebarRead,
  type ProfileRevision,
} from "./types.ts";

export function parsePrivateProfileDraftGuard(
  value: unknown,
): PrivateProfileDraftGuard | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).length !== 4) return undefined;
  for (const key of ["profileId", "lifetime", "baseRevision", "revision"]) {
    const field = raw[key];
    if (
      typeof field !== "string" ||
      field.length === 0 ||
      field.length > 256 ||
      field.includes("\0")
    )
      return undefined;
  }
  return raw as unknown as PrivateProfileDraftGuard;
}

function savedText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes("\0") &&
    !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value) &&
    Buffer.byteLength(value, "utf8") <= 1024
  );
}

function savedObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function parseSavedSidebarProducer(
  value: unknown,
): PrivateSavedSidebarRead["producer"] | undefined {
  if (
    !savedObject(value, ["epoch", "sequence"]) ||
    typeof value["epoch"] !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value["epoch"]) ||
    !Number.isSafeInteger(value["sequence"]) ||
    (value["sequence"] as number) < 0
  )
    return undefined;
  return value as unknown as PrivateSavedSidebarRead["producer"];
}

export function parsePrivateSavedSidebarRead(
  value: unknown,
  profileId: string,
): PrivateSavedSidebarRead | undefined {
  if (
    !savedObject(value, ["producer", "state"]) ||
    !parseSavedSidebarProducer(value["producer"]) ||
    Buffer.byteLength(JSON.stringify(value), "utf8") > 16_384
  )
    return undefined;
  const state = value["state"];
  if (
    !savedObject(state, ["profileId", "status", "reason"]) &&
    !savedObject(state, [
      "profileId",
      "status",
      "basis",
      "value",
      "localOverridePresent",
      "provenance",
      "warnings",
    ])
  )
    return undefined;
  if (!savedText(state["profileId"]) || state["profileId"] !== profileId) return undefined;
  if (state["status"] !== "ready") {
    if (!savedObject(state, ["profileId", "status", "reason"])) return undefined;
    const reasons =
      state["status"] === "invalid"
        ? ["invalid-sidebar", "unsupported-sidebar-version", "invalid-saved-profile"]
        : state["status"] === "unavailable"
          ? [
              "profile-missing",
              "profile-deleted",
              "profile-corrupt",
              "profile-unreadable",
              "dependency-unavailable",
              "runtime-unavailable",
              "projection-too-large",
            ]
          : [];
    return reasons.includes(state["reason"] as string)
      ? (value as unknown as PrivateSavedSidebarRead)
      : undefined;
  }
  const basis = state["basis"];
  if (
    !savedObject(basis, ["savedRevision", "builtinRevision", "configuredRevision", "revisions"]) ||
    !savedText(basis["savedRevision"]) ||
    !savedText(basis["builtinRevision"]) ||
    (basis["configuredRevision"] !== null && !savedText(basis["configuredRevision"])) ||
    !Array.isArray(basis["revisions"]) ||
    basis["revisions"].length > 32 ||
    typeof state["localOverridePresent"] !== "boolean"
  )
    return undefined;
  let previous: string | undefined;
  let root = false;
  for (const entry of basis["revisions"] as unknown[]) {
    if (
      !savedObject(entry, ["profileId", "status", "revision"]) &&
      !savedObject(entry, ["profileId", "status"])
    )
      return undefined;
    const id = entry["profileId"];
    if (!savedText(id) || (previous !== undefined && previous >= id)) return undefined;
    previous = id;
    if (entry["status"] === "available") {
      if (!savedObject(entry, ["profileId", "status", "revision"]) || !savedText(entry["revision"]))
        return undefined;
      if (id === profileId) root = entry["revision"] === basis["savedRevision"];
    } else if (!savedObject(entry, ["profileId", "status"]) || entry["status"] !== "deleted")
      return undefined;
  }
  if (!root) return undefined;
  const layout = validateSidebarLayout(state["value"] === null ? undefined : state["value"]);
  if (layout.status === "invalid" || (state["value"] !== null && layout.status !== "valid"))
    return undefined;
  const provenance = state["provenance"];
  if (
    provenance === null ||
    typeof provenance !== "object" ||
    Array.isArray(provenance) ||
    Object.keys(provenance).length > 10
  )
    return undefined;
  for (const [pointer, source] of Object.entries(provenance)) {
    if (
      ![
        "/sidebar",
        "/sidebar/version",
        "/sidebar/modules",
        "/sidebar/rails",
        "/sidebar/rails/left",
        "/sidebar/rails/right",
        "/sidebar/rails/left/width",
        "/sidebar/rails/left/collapsed",
        "/sidebar/rails/right/width",
        "/sidebar/rails/right/collapsed",
      ].includes(pointer) ||
      !savedObject(source, ["kind", "profileId", "revision", "state"]) ||
      !["builtin", "configured", "saved"].includes(source["kind"] as string) ||
      (source["profileId"] !== null && !savedText(source["profileId"])) ||
      !savedText(source["revision"]) ||
      !["value", "removed"].includes(source["state"] as string)
    )
      return undefined;
  }
  if (!Array.isArray(state["warnings"]) || state["warnings"].length > 32) return undefined;
  const warnings = new Set<string>();
  for (const warning of state["warnings"] as unknown[]) {
    if (
      !savedObject(warning, ["profileId", "reason"]) ||
      !savedText(warning["profileId"]) ||
      warning["reason"] !== "deleted-source" ||
      warnings.has(warning["profileId"]) ||
      !(basis["revisions"] as ProfileRevision[]).some(
        (entry) => entry.profileId === warning["profileId"] && entry.status === "deleted",
      )
    )
      return undefined;
    warnings.add(warning["profileId"]);
  }
  return value as unknown as PrivateSavedSidebarRead;
}
