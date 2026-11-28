import {
  getNamedType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isIntrospectionType,
  isListType,
  isNonNullType,
  isObjectType,
  isRequiredArgument,
  isRequiredInputField,
  isScalarType,
  isSpecifiedScalarType,
  isUnionType,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInputField,
  type GraphQLInputType,
  type GraphQLNamedType,
  type GraphQLSchema,
} from "graphql";
import { oneLine } from "./nodes.ts";

export type Kind = "object" | "interface" | "union" | "enum" | "input" | "scalar";
const KINDS: readonly Kind[] = ["object", "interface", "union", "enum", "input", "scalar"];

export const kindOf = (type: GraphQLNamedType): Kind =>
  isObjectType(type)
    ? "object"
    : isInterfaceType(type)
      ? "interface"
      : isUnionType(type)
        ? "union"
        : isEnumType(type)
          ? "enum"
          : isInputObjectType(type)
            ? "input"
            : "scalar";

/** A field of an object, interface or input type, with what the explorer shows of it. */
export interface Member {
  readonly name: string;
  readonly type: string;
  readonly args: readonly GraphQLArgument[];
  readonly description: string;
  readonly deprecated: string | undefined;
  /** The named type the member returns or holds. */
  readonly target: GraphQLNamedType;
  /** Input fields: whether a value must be given. */
  readonly required: boolean;
}

const argText = (arg: GraphQLArgument | GraphQLInputField) =>
  `${arg.name}: ${String(arg.type)}${arg.defaultValue === undefined ? "" : ` = ${JSON.stringify(arg.defaultValue)}`}`;
export const signature = (member: Member) =>
  `${member.name}${member.args.length > 0 ? `(${member.args.map(argText).join(", ")})` : ""}: ${member.type}`;

const fromField = (field: GraphQLField<unknown, unknown>): Member => ({
  name: field.name,
  type: String(field.type),
  args: field.args,
  description: field.description ?? "",
  deprecated: field.deprecationReason ?? undefined,
  target: getNamedType(field.type),
  required: false,
});
const fromInput = (field: GraphQLInputField): Member => ({
  name: field.name,
  type: String(field.type),
  args: [],
  description: field.description ?? "",
  deprecated: field.deprecationReason ?? undefined,
  target: getNamedType(field.type),
  required: isRequiredInputField(field),
});

export function members(type: GraphQLNamedType): Member[] {
  if (isObjectType(type) || isInterfaceType(type))
    return Object.values(type.getFields()).map(fromField);
  if (isInputObjectType(type)) return Object.values(type.getFields()).map(fromInput);
  return [];
}

/** The types a union holds or an object implements, as references to follow. */
export function related(type: GraphQLNamedType): GraphQLNamedType[] {
  if (isUnionType(type)) return [...type.getTypes()];
  if (isObjectType(type) || isInterfaceType(type)) return [...type.getInterfaces()];
  return [];
}

export const rootNames = (schema: GraphQLSchema): string[] =>
  [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()].flatMap((type) =>
    type ? [type.name] : [],
  );
export function rootKind(schema: GraphQLSchema, type: GraphQLNamedType): string | undefined {
  if (schema.getQueryType() === type) return "query";
  if (schema.getMutationType() === type) return "mutation";
  if (schema.getSubscriptionType() === type) return "subscription";
  return undefined;
}

/** Every type a person defines (not the introspection types), the roots first, then by kind and name. */
export function userTypes(schema: GraphQLSchema): GraphQLNamedType[] {
  const roots = rootNames(schema);
  const rank = (type: GraphQLNamedType) =>
    roots.includes(type.name)
      ? roots.indexOf(type.name)
      : roots.length + KINDS.indexOf(kindOf(type));
  return Object.values(schema.getTypeMap())
    .filter((type) => !isIntrospectionType(type) && !isSpecifiedScalarType(type))
    .toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export interface Hit {
  readonly type: GraphQLNamedType;
  /** Where the words matched besides the type's name: field names, enum values. */
  readonly via: readonly string[];
}

/** Types whose name, description, field names or enum values contain every word. */
export function search(schema: GraphQLSchema, query: string): Hit[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const all = userTypes(schema);
  if (words.length === 0) return all.map((type) => ({ type, via: [] }));
  const out: Hit[] = [];
  for (const type of all) {
    const named = [
      type.name,
      ...members(type).map((member) => member.name),
      ...(isEnumType(type) ? type.getValues().map((value) => value.name) : []),
    ];
    const text = `${type.name} ${type.description ?? ""} ${named.join(" ")} ${members(type)
      .map((member) => member.description)
      .join(" ")}`.toLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    out.push({
      type,
      via: named.slice(1).filter((name) => words.some((word) => name.toLowerCase().includes(word))),
    });
  }
  return out.toSorted(
    (a, b) =>
      Number(b.type.name.toLowerCase().includes(words[0] ?? "")) -
        Number(a.type.name.toLowerCase().includes(words[0] ?? "")) || 0,
  );
}

/** Types whose name holds the letters of `name` in order (a misspelling, a shortening). */
export function similar(schema: GraphQLSchema, name: string): GraphQLNamedType[] {
  const letters = name.toLowerCase().replaceAll(/\s+/gu, "").split("");
  return userTypes(schema).filter((type) => {
    let at = 0;
    for (const letter of type.name.toLowerCase().split("")) if (letter === letters[at]) at++;
    return at === letters.length;
  });
}

/** A type by name (any case). */
export function findType(schema: GraphQLSchema, name: string): GraphQLNamedType | undefined {
  const wanted = name.trim();
  return (
    schema.getType(wanted) ??
    Object.values(schema.getTypeMap()).find(
      (type) => type.name.toLowerCase() === wanted.toLowerCase() && !isIntrospectionType(type),
    )
  );
}

export const describeKind = (type: GraphQLNamedType): string =>
  isEnumType(type)
    ? `${type.getValues().length} values`
    : isUnionType(type)
      ? `${type.getTypes().length} types`
      : isScalarType(type)
        ? "scalar"
        : `${members(type).length} fields`;

/** The type as SDL-ish text, for the model: description, heading, then one line per member. */
export function typeText(
  schema: GraphQLSchema,
  type: GraphQLNamedType,
  limit: number,
  descriptionChars: number,
): { text: string; truncated: boolean } {
  const lines: string[] = [];
  const note = (description: string | null | undefined) =>
    description ? [`  # ${oneLine(description, descriptionChars)}`] : [];
  const root = rootKind(schema, type);
  const base = (keyword: string, extra = "") => `${keyword} ${type.name}${extra}`;
  if (type.description) lines.push(`# ${oneLine(type.description, descriptionChars)}`);
  let truncated = false;
  const list = <T>(items: readonly T[], line: (item: T) => string[]) => {
    for (const item of items.slice(0, limit)) lines.push(...line(item));
    if (items.length > limit) {
      truncated = true;
      lines.push(`  … ${items.length - limit} more`);
    }
  };
  if (isEnumType(type)) {
    lines.push(base("enum", " {"));
    list(type.getValues(), (value) => [
      ...note(value.description),
      `  ${value.name}${value.deprecationReason ? `  # deprecated: ${oneLine(value.deprecationReason, 120)}` : ""}`,
    ]);
    lines.push("}");
  } else if (isUnionType(type)) lines.push(`union ${type.name} = ${type.getTypes().join(" | ")}`);
  else if (isScalarType(type)) lines.push(`scalar ${type.name}`);
  else {
    const keyword = isInputObjectType(type)
      ? "input"
      : isInterfaceType(type)
        ? "interface"
        : "type";
    const parents = related(type).map(String);
    lines.push(
      base(
        keyword,
        `${parents.length > 0 ? ` implements ${parents.join(" & ")}` : ""} {${root ? `  # ${root} root` : ""}`,
      ),
    );
    list(members(type), (member) => [
      ...note(member.description),
      `  ${signature(member)}${member.deprecated === undefined ? "" : `  # deprecated${member.deprecated === "" ? "" : `: ${oneLine(member.deprecated, 120)}`}`}`,
    ]);
    lines.push("}");
  }
  return { text: lines.join("\n"), truncated };
}

/** A member's details as readable lines: description, deprecation, arguments with their types and descriptions. */
export function memberText(member: Member, descriptionChars: number): string {
  const lines = [signature(member)];
  if (member.description !== "") lines.push(oneLine(member.description, descriptionChars));
  if (member.deprecated !== undefined)
    lines.push(
      `Deprecated${member.deprecated === "" ? "." : `: ${oneLine(member.deprecated, 200)}`}`,
    );
  for (const arg of member.args)
    lines.push(
      `  ${isRequiredArgument(arg) ? "required " : ""}${argText(arg)}${arg.description ? ` - ${oneLine(arg.description, 160)}` : ""}${arg.deprecationReason ? ` (deprecated: ${oneLine(arg.deprecationReason, 80)})` : ""}`,
    );
  if (member.required) lines.push("  Required in an input.");
  return lines.join("\n");
}

/** A JSON value that satisfies a variable's type (used for the variables of a generated query). */
function sample(type: GraphQLInputType, depth = 0): unknown {
  if (isNonNullType(type)) return sample(type.ofType, depth);
  if (isListType(type)) return [];
  if (isEnumType(type)) return type.getValues()[0]?.name ?? "";
  if (isInputObjectType(type))
    return depth > 2
      ? {}
      : Object.fromEntries(
          Object.values(type.getFields())
            .filter(isRequiredInputField)
            .map((field) => [field.name, sample(field.type, depth + 1)]),
        );
  const name = (type as GraphQLNamedType).name;
  return name === "Int" || name === "Float" ? 0 : name === "Boolean" ? false : "";
}

/** The fields to ask for: scalars and enums first, then one level of objects; deprecated and argument-needing fields are left out. */
function selection(type: GraphQLNamedType, depth: number, budget: { left: number }): string {
  if (isUnionType(type)) return "__typename";
  if (!isObjectType(type) && !isInterfaceType(type)) return "";
  const usable = Object.values(type.getFields()).filter(
    (field) => !field.deprecationReason && !field.args.some(isRequiredArgument),
  );
  const leaves = usable.filter((field) => {
    const named = getNamedType(field.type);
    return isScalarType(named) || isEnumType(named);
  });
  const picks = leaves.slice(0, 6).map((field) => field.name);
  if (depth < 1)
    for (const field of usable.filter((item) => !leaves.includes(item)).slice(0, 2)) {
      const inner = selection(getNamedType(field.type), depth + 1, budget);
      if (inner !== "" && budget.left-- > 0) picks.push(`${field.name} { ${inner} }`);
    }
  return picks.length > 0 ? picks.join(" ") : "__typename";
}

/** A runnable query for one field of a root type, with variables for its arguments. */
export function skeleton(
  schema: GraphQLSchema,
  rootName: string,
  fieldName: string,
): { query: string; variables: string } | undefined {
  const type = schema.getType(rootName);
  const kind = type ? rootKind(schema, type) : undefined;
  if (!type || !kind || !(isObjectType(type) || isInterfaceType(type))) return undefined;
  const field = type.getFields()[fieldName];
  if (!field) return undefined;
  const wanted = field.args.filter(isRequiredArgument);
  const inner = selection(getNamedType(field.type), 0, { left: 6 });
  const call =
    wanted.length > 0 ? `(${wanted.map((arg) => `${arg.name}: $${arg.name}`).join(", ")})` : "";
  const head =
    wanted.length > 0
      ? `(${wanted.map((arg) => `$${arg.name}: ${String(arg.type)}`).join(", ")})`
      : "";
  const name = `${fieldName[0]?.toUpperCase() ?? ""}${fieldName.slice(1)}`;
  return {
    query: `${kind} ${name}${head} { ${fieldName}${call}${inner === "" ? "" : ` { ${inner} }`} }`,
    variables:
      wanted.length === 0
        ? ""
        : JSON.stringify(Object.fromEntries(wanted.map((arg) => [arg.name, sample(arg.type)]))),
  };
}
