/**
 * Editable profile field catalog derived from the registry.
 */
import { PROFILE_FIELDS } from "./profile-registry.ts";
import {
  asNode,
  blockProperties,
  type Profile,
  type SchemaNode,
  isPlainObject,
} from "./profile-schema.ts";

/** How a field is edited. `opaque` = a record/union/nested shape needing a guided editor. */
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
  /** Closed scalar choices, when the registry expresses them as literals. */
  readonly options?: readonly string[];
}

type PrimitiveKind = "string" | "number" | "boolean";

interface LiteralOptions {
  readonly kind: PrimitiveKind;
  readonly values: readonly string[];
}

function primitiveLiteral(value: unknown): { kind: PrimitiveKind; value: string } | undefined {
  if (typeof value === "string") return { kind: "string", value };
  if (typeof value === "number" && Number.isFinite(value)) {
    return { kind: "number", value: String(value) };
  }
  if (typeof value === "boolean") return { kind: "boolean", value: String(value) };
  return undefined;
}

function literalOptions(node: SchemaNode): LiteralOptions | undefined {
  const literals: unknown[] = [];
  if (node.const !== undefined) literals.push(node.const);
  if (Array.isArray(node.enum)) literals.push(...node.enum);
  if (Array.isArray(node.anyOf)) {
    const branches = node.anyOf.map(asNode);
    if (branches.length === 0 || branches.some((branch) => branch === undefined)) return undefined;
    for (const branch of branches) {
      if (branch?.const === undefined) return undefined;
      literals.push(branch.const);
    }
  }
  if (literals.length === 0) return undefined;
  const values = literals.map(primitiveLiteral);
  if (values.some((value) => value === undefined)) return undefined;
  const first = values[0];
  if (first === undefined || values.some((value) => value?.kind !== first.kind)) return undefined;
  return {
    kind: first.kind,
    values: [
      ...new Set(
        values.map((value) => value?.value).filter((value): value is string => value !== undefined),
      ),
    ],
  };
}

function fieldKind(node: SchemaNode): ProfileFieldKind {
  const literals = literalOptions(node);
  if (literals !== undefined) return literals.kind;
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
  const literals = literalOptions(node);
  return {
    path: block === leaf ? block : `${block}.${leaf}`,
    block,
    leaf,
    kind: fieldKind(node),
    description: describe(node),
    ...(literals === undefined ? {} : { options: literals.values }),
  };
}

/**
 * Every field the registry declares, flattened to at most `block.leaf`. Profile
 * blocks nest one object below the top by design, so a deeper shape stays
 * `opaque` and is routed to a structure-specific control rather than
 * mis-rendered as a scalar.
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
export function getProfileField(profile: Readonly<Record<string, unknown>>, path: string): unknown {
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
export function setProfileField(
  profile: Readonly<Record<string, unknown>>,
  path: string,
  value: unknown,
): Profile {
  const [block, leaf] = path.split(".");
  if (block === undefined) return profile as Profile;
  const next: Record<string, unknown> = { ...profile };
  if (leaf === undefined) {
    if (value === undefined) Reflect.deleteProperty(next, block);
    else next[block] = value;
    return next as Profile;
  }
  const current = next[block];
  const body: Record<string, unknown> = isPlainObject(current) ? { ...current } : {};
  if (value === undefined) Reflect.deleteProperty(body, leaf);
  else body[leaf] = value;
  if (Object.keys(body).length === 0) Reflect.deleteProperty(next, block);
  else next[block] = body;
  return next as Profile;
}
