/**
 * Editable profile field catalog derived from the registry.
 */
import { PROFILE_FIELDS } from "@synthryn/sypi-coding-agent";
import {
  asNode,
  blockProperties,
  type Profile,
  type SchemaNode,
  isPlainObject,
} from "@synthryn/sypi-coding-agent";

// ── field catalog ────────────────────────────────────────────────────────────

/** How a field is edited. `opaque` = a record/union/nested shape only the JSON can express. */
export type ProfileFieldKind = "boolean" | "number" | "string" | "stringList" | "opaque";

/** One editable field, derived from the registry so a new field needs no second edit. */
export interface ProfileField {
  /** Dotted path into the profile body, e.g. `compaction.autoCompact`. */
  readonly path: string;
  /** Top-level registry key this field lives under. */
  readonly block: string;
  /** Leaf name within the block (equal to `block` for a top-level scalar). */
  readonly leaf: string;
  readonly kind: ProfileFieldKind;
  readonly description: string;
}

function fieldKind(node: SchemaNode): ProfileFieldKind {
  switch (node.type) {
    case "boolean":
      return "boolean";
    case "number":
      return "number";
    case "string":
      return "string";
    case "array":
      return asNode(node.items)?.type === "string" ? "stringList" : "opaque";
    default:
      return "opaque";
  }
}

function describe(node: SchemaNode): string {
  return typeof node.description === "string" ? node.description : "";
}

function catalogEntry(block: string, leaf: string, node: SchemaNode): ProfileField {
  return {
    path: block === leaf ? block : `${block}.${leaf}`,
    block,
    leaf,
    kind: fieldKind(node),
    description: describe(node),
  };
}

/**
 * Every field the registry declares, flattened to at most `block.leaf`. Profile
 * blocks nest one object below the top by design, so a deeper shape stays
 * `opaque` and is edited in the JSON rather than mis-rendered as a scalar.
 */
export function profileFieldCatalog(): ProfileField[] {
  const fields: ProfileField[] = [];
  for (const [block, raw] of Object.entries(PROFILE_FIELDS)) {
    const node = asNode(raw);
    if (node === undefined) continue;
    const properties = blockProperties(node);
    if (properties === undefined) {
      fields.push(catalogEntry(block, block, node));
      continue;
    }
    for (const [leaf, child] of Object.entries(properties)) {
      const childNode = asNode(child);
      if (childNode !== undefined) fields.push(catalogEntry(block, leaf, childNode));
    }
  }
  return fields;
}

/** One-line summary of a block, for the block picker: how many of its fields are set. */
export function blockDescription(block: string): string {
  const node = asNode(PROFILE_FIELDS[block as keyof typeof PROFILE_FIELDS]);
  return node === undefined ? "" : describe(node);
}

/** Read a catalog field's current value (`undefined` when unset). */
export function getProfileField(profile: Profile, path: string): unknown {
  const [block, leaf] = path.split(".");
  if (block === undefined) return undefined;
  const top = (profile as Record<string, unknown>)[block];
  if (leaf === undefined) return top;
  return isPlainObject(top) ? top[leaf] : undefined;
}

/**
 * Return `profile` with one catalog field set, or cleared when `value` is
 * `undefined`. Clearing the last key of a block drops the block too, so an
 * emptied block never lingers as `{}` in the file.
 */
export function setProfileField(profile: Profile, path: string, value: unknown): Profile {
  const [block, leaf] = path.split(".");
  if (block === undefined) return profile;
  const next: Record<string, unknown> = { ...profile };
  if (leaf === undefined) {
    if (value === undefined) delete next[block];
    else next[block] = value;
    return next as Profile;
  }
  const current = next[block];
  const body: Record<string, unknown> = isPlainObject(current) ? { ...current } : {};
  if (value === undefined) delete body[leaf];
  else body[leaf] = value;
  if (Object.keys(body).length === 0) delete next[block];
  else next[block] = body;
  return next as Profile;
}
