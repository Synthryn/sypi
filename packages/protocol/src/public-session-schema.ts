import { toUSVString, types as runtimeTypes } from "node:util";

// These codecs establish shape and inert compatibility, never a principal or permission.
export type Schema<T> = (value: unknown) => T;
export type Infer<S> = S extends Schema<infer T> ? T : never;
export function invalid(): never {
  throw new SyntaxError("invalid public session contract");
}
export function literal<const T extends string | number | boolean | null>(expected: T): Schema<T> {
  return (value) => (value === expected ? expected : invalid());
}
export function integer(min: number, max = Number.MAX_SAFE_INTEGER): Schema<number> {
  return (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
      ? value
      : invalid();
}
export function text(max: number, min = 0): Schema<string> {
  return (value) =>
    typeof value === "string" &&
    value === toUSVString(value) &&
    Buffer.byteLength(value, "utf8") >= min &&
    Buffer.byteLength(value, "utf8") <= max
      ? value
      : invalid();
}
export function object<const S extends Record<string, Schema<unknown>>>(
  fields: S,
): Schema<{ readonly [K in keyof S]: Infer<S[K]> }> {
  return (value) => {
    if (
      value === null ||
      typeof value !== "object" ||
      runtimeTypes.isProxy(value) ||
      Array.isArray(value)
    )
      return invalid();
    const input: object = value;
    const keys = Object.keys(fields);
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== null && prototype !== Object.prototype) return invalid();
    if (
      Reflect.ownKeys(input).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(input, key))
    )
      return invalid();
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      const schema = fields[key];
      if (!schema) return invalid();
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value"))
        return invalid();
      Object.defineProperty(result, key, { value: schema(descriptor.value), enumerable: true });
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the mapped result is built field by field from the per-key schemas
    return result as { readonly [K in keyof S]: Infer<S[K]> };
  };
}
export function array<T>(schema: Schema<T>, max = 128): Schema<readonly T[]> {
  return (value) => {
    if (
      value === null ||
      typeof value !== "object" ||
      runtimeTypes.isProxy(value) ||
      !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > max ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      return invalid();
    const result: T[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !Object.hasOwn(descriptor, "value")) return invalid();
      result.push(schema(descriptor.value));
    }
    return result;
  };
}
export function union<const S extends readonly Schema<unknown>[]>(
  ...schemas: S
): Schema<Infer<S[number]>> {
  return (value) => {
    for (const schema of schemas) {
      try {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the matching schema's own output type
        return schema(value) as Infer<S[number]>;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return invalid();
  };
}
export function unique<T>(
  schema: Schema<readonly T[]>,
  key: (value: T) => string,
): Schema<readonly T[]> {
  return (value) => {
    const result = schema(value);
    return new Set(result.map(key)).size === result.length ? result : invalid();
  };
}
export const id = text(256, 1);
export const revision = id;
export const content = text(65_536);
export const icon = (value: unknown): string =>
  typeof value === "string" && /^[a-z][a-z0-9.-]{0,31}$/u.test(value) ? value : invalid();
export const label = text(1024);
export const boolean = union(literal(true), literal(false));
export const cursor: Schema<string> = (value) => {
  const result = text(128, 1)(value);
  return /^(0|[1-9][0-9]*)$/u.test(result) ? result : invalid();
};
export const protocol = object({ major: integer(0), minor: integer(0) });
export const version = object({ major: integer(0), minor: integer(0), patch: integer(0) });
export const identity = object({ runtimeId: id, historyId: id, sessionId: id });
export const execution = object({
  profileId: id,
  runId: id,
  generation: id,
  configRevision: revision,
});
export const limits = object({
  frameBytes: integer(1024, 1_048_576),
  nesting: integer(4, 64),
  identifierBytes: integer(1, 256),
  collectionEntries: integer(1, 128),
});
export const interaction = union(
  literal("text"),
  literal("group"),
  literal("choice"),
  literal("input"),
  literal("button"),
  literal("diff"),
  literal("table"),
  literal("code"),
  literal("image"),
  literal("progress"),
  literal("badges"),
);
/** Every node kind a panel may draw; the cap on a view's required kinds is this many. */
export const PUBLIC_INTERACTION_KINDS = 11;
export const interactions = unique(array(interaction, PUBLIC_INTERACTION_KINDS), (value) => value);
export const identifiers = unique(array(id), (value) => value);
export const target = object({ identity, operationId: id });
const operationShape = object({
  operationId: id,
  submissionId: id,
  profileId: id,
  configRevision: revision,
  status: union(
    literal("queued"),
    literal("running"),
    literal("completed"),
    literal("failed"),
    literal("cancelled"),
  ),
  execution: union(execution, literal(null)),
  effects: union(literal("none"), literal("known"), literal("unknown")),
});
export const operation: typeof operationShape = (value) => {
  const result = operationShape(value);
  if (result.status === "queued" && (result.execution !== null || result.effects !== "none"))
    return invalid();
  if (
    (result.status === "running" || result.status === "completed" || result.status === "failed") &&
    result.execution === null
  )
    return invalid();
  if (result.execution === null && result.effects !== "none") return invalid();
  if (
    result.execution &&
    (result.execution.profileId !== result.profileId ||
      result.execution.configRevision !== result.configRevision)
  )
    return invalid();
  return result;
};
const approvalAction = object({
  kind: literal("file-replace"),
  workspaceId: id,
  relativePath: content,
  expectedContentRevision: revision,
  replacementText: content,
});
export const approval = object({
  approvalId: id,
  target,
  execution,
  nonce: id,
  actionRevision: revision,
  action: approvalAction,
});
export const decision = union(literal("approve"), literal("deny"));
export const approvalDecision = object({
  approvalId: id,
  target,
  execution,
  nonce: id,
  actionRevision: revision,
  decision,
});
export const scope = object({
  pluginId: id,
  pluginGeneration: id,
  viewId: id,
  viewRevision: revision,
});
