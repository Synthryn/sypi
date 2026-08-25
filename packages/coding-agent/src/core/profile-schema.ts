/**
 * Profile document schema and diagnostics.
 */
import { type Static, Type } from "typebox";
import { Check, Errors } from "typebox/value";
import { PROFILE_FIELDS, STRICT_FIELDS } from "./profile-registry.ts";

/** Plain JSON object guard shared by schema, catalog, and persistence. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Minimal Typebox node shape shared by diagnostics and catalog traversal. */
export interface SchemaNode {
  readonly type?: unknown;
  readonly description?: unknown;
  readonly const?: unknown;
  readonly enum?: unknown;
  readonly anyOf?: unknown;
  readonly properties?: unknown;
  readonly items?: unknown;
}

export function asNode(value: unknown): SchemaNode | undefined {
  return isPlainObject(value) ? (value as SchemaNode) : undefined;
}

export function blockProperties(node: SchemaNode): Record<string, unknown> | undefined {
  if (node.type !== "object" || !isPlainObject(node.properties)) return undefined;
  return node.properties;
}

/** URL an editor resolves the profile `$schema` from (the committed schema on the default branch). */
export const PROFILE_SCHEMA_URL = "https://synthryn.com/sypi/profile.schema.json";

/**
 * The whole profile file, permissive: unknown keys pass so a profile written
 * for a newer build still loads. Serialized verbatim to `profile.schema.json`
 * for editor autocomplete and value-type hints.
 */
export const PROFILE_DOC_SCHEMA = Type.Object(PROFILE_FIELDS, {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: PROFILE_SCHEMA_URL,
  title: "sypi profile",
  description:
    "A sypi profile (sypi/profiles/<name>.json). Permissive: unknown keys are allowed; this schema drives editor autocomplete and value-type hints, not enforcement.",
  additionalProperties: true,
});

/** The subset {@link readProfile} enforces at load, picked from the one schema above. */
const PROFILE_BODY_SCHEMA = Type.Pick(PROFILE_DOC_SCHEMA, STRICT_FIELDS);

/**
 * A profile: its file name plus every field the schema declares. Derived, so a
 * field cannot exist in one of the two and be missing from the other.
 */
export type Profile = { name: string } & Static<typeof PROFILE_DOC_SCHEMA>;

// ── diagnostics ──────────────────────────────────────────────────────────────

/**
 * What a diagnostic is about. `invalid` and `unreadable` mean the profile did
 * not load; `unknown` is advisory — the key is carried through untouched so a
 * profile written for a newer build still works.
 */
export type ProfileIssue = "invalid" | "unknown" | "unreadable";

/** Which layer of {@link resolveProfile} the file belongs to. */
export type ProfileLayer = "profile" | "project";

/** One thing wrong with a profile file, named down to the field. */
export interface ProfileDiagnostic {
  /** Dotted path to the offending key; empty when the whole file is the problem. */
  readonly path: string;
  readonly issue: ProfileIssue;
  /** Why it was rejected, in the words the reader gets. */
  readonly reason: string;
  readonly layer: ProfileLayer;
}

/** A profile read: the loaded profile when it validated, plus everything wrong with the file. */
export interface ProfileReport {
  readonly profile: Profile | undefined;
  readonly diagnostics: readonly ProfileDiagnostic[];
}

/** Keys a profile file may carry that are not settings: the editor pointer and its own name. */
const NON_FIELD_KEYS = new Set(["$schema", "name"]);

/** JSON-pointer instance path (`/a/b`) to the dotted path a user typed (`a.b`). */
function pointerToPath(pointer: string): string {
  return pointer.split("/").filter(Boolean).join(".");
}

/**
 * Strict-schema violations, one per offending key. A union reports one error
 * per branch plus an `anyOf` summary; the summary is the only one describing
 * the field rather than a branch it was never meant to match, so it wins.
 */
function invalidFieldDiagnostics(body: unknown, layer: ProfileLayer): ProfileDiagnostic[] {
  const byPath = new Map<string, string>();
  for (const error of Errors(PROFILE_BODY_SCHEMA, body)) {
    const path = pointerToPath(error.instancePath);
    if (error.keyword === "anyOf" || !byPath.has(path)) byPath.set(path, error.message);
  }
  return [...byPath].map(([path, reason]) => ({ path, issue: "invalid", reason, layer }) as const);
}

/**
 * Keys the registry does not declare, at the top level and one level into each
 * declared block — the depth the registry itself describes. A block that is a
 * free-form record has no declared keys, so it is not descended into.
 */
function unknownKeyDiagnostics(
  body: Record<string, unknown>,
  layer: ProfileLayer,
): ProfileDiagnostic[] {
  const reason = "not a known setting";
  const found: ProfileDiagnostic[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (NON_FIELD_KEYS.has(key)) continue;
    const declared = asNode(PROFILE_FIELDS[key as keyof typeof PROFILE_FIELDS]);
    if (declared === undefined) {
      found.push({ path: key, issue: "unknown", reason, layer });
      continue;
    }
    const properties = blockProperties(declared);
    if (properties === undefined || !isPlainObject(value)) continue;
    for (const leaf of Object.keys(value)) {
      if (!(leaf in properties)) {
        found.push({ path: `${key}.${leaf}`, issue: "unknown", reason, layer });
      }
    }
  }
  return found;
}

/**
 * Everything wrong with an already-parsed profile body: rejected values first,
 * then unrecognized keys. Both are reported even when the profile fails to
 * load, so one pass over a hand-edited file lists every fix it needs.
 */
export function profileDiagnostics(body: unknown, layer: ProfileLayer): ProfileDiagnostic[] {
  if (!isPlainObject(body)) {
    return [{ path: "", issue: "unreadable", reason: "expected a JSON object", layer }];
  }
  const invalid = Check(PROFILE_BODY_SCHEMA, body) ? [] : invalidFieldDiagnostics(body, layer);
  return [...invalid, ...unknownKeyDiagnostics(body, layer)];
}

/** One diagnostic as a line a user can act on: where, what is wrong, then what to do. */
export function describeProfileDiagnostic(diagnostic: ProfileDiagnostic): string {
  const where = diagnostic.layer === "project" ? "project override " : "";
  switch (diagnostic.issue) {
    case "unreadable":
      return `${where}${diagnostic.reason} - repair the file, or delete it to re-seed`;
    case "unknown":
      return `${where}"${diagnostic.path}" ${diagnostic.reason} - check the spelling or remove it`;
    default:
      return `${where}"${diagnostic.path}" ${diagnostic.reason} - correct the value`;
  }
}
