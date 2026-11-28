import type { Configuration } from "./config.ts";
import { build, curl, draftFor } from "./request.ts";
import { briefType, describeType, exampleOf, json } from "./schema.ts";
import type { Content, Operation, Spec } from "./spec.ts";

export const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
const oneLine = (value: string, limit: number) =>
  clip(value.replaceAll(/\s+/gu, " ").trim(), limit);

export const PARAM_COLUMNS = ["Name", "In", "Type", "Required", "Description"];
export const REPLY_COLUMNS = ["Status", "Description", "Body"];

export const paramRows = (spec: Spec, op: Operation): string[][] =>
  op.params.map((param) => [
    param.deprecated ? `${param.name} (deprecated)` : param.name,
    param.in,
    briefType(spec.root, param.schema),
    param.required ? "yes" : "no",
    oneLine(param.description, 120),
  ]);

export const replyRows = (spec: Spec, op: Operation): string[][] =>
  op.replies.map((reply) => [
    reply.status,
    oneLine(reply.description, 120),
    reply.contents
      .map((content) => `${content.type}: ${briefType(spec.root, content.schema)}`)
      .join("; "),
  ]);

/** The schema of a body as text, expanded to the configured depth. */
export const schemaText = (spec: Spec, config: Configuration, content: Content): string =>
  describeType(spec.root, content.schema, config.schemaDepth);

/** The document's example for a body, else one made from its schema. */
export function exampleText(spec: Spec, content: Content): string {
  const value =
    content.example !== undefined ? content.example : exampleOf(spec.root, content.schema);
  return typeof value === "string" && !/json/iu.test(content.type) ? value : json(value);
}

/** The credentials an operation needs, in words. */
export const authText = (spec: Spec, op: Operation): string =>
  op.security.map((name) => `${name} (${spec.schemes[name]?.label ?? "not defined"})`).join(", ");

export const heading = (op: Operation, config: Configuration): string =>
  `${op.method} ${op.path}${op.named ? ` (${op.id})` : ""}${op.deprecated ? ` ${config.deprecatedGlyph} deprecated` : ""}`;

/** Everything the model needs to call one operation, as text. */
export function operationText(spec: Spec, op: Operation, config: Configuration): string {
  const lines: string[] = [heading(op, config)];
  if (op.summary !== "") lines.push(op.summary);
  if (op.description !== "") lines.push("", clip(op.description.trim(), config.descriptionChars));
  lines.push("", `Tags: ${op.tags.join(", ")}`);
  const draft = draftFor(op, spec, config);
  if (op.security.length > 0) lines.push(`Auth: ${authText(spec, op)}`);
  lines.push(`Server: ${draft.server}`);
  if (op.params.length > 0) {
    lines.push("", "Parameters:");
    for (const param of op.params)
      lines.push(
        `  ${param.name} (${param.in}${param.required ? ", required" : ""}) ${briefType(spec.root, param.schema)}${param.description === "" ? "" : ` - ${oneLine(param.description, 160)}`}`,
      );
  }
  if (op.body) {
    lines.push("", `Request body${op.body.required ? " (required)" : ""}:`);
    for (const content of op.body.contents.slice(0, 3))
      lines.push(`  ${content.type}`, indent(schemaText(spec, config, content)));
    const first = op.body.contents[0];
    if (first)
      lines.push("  example:", indent(clip(exampleText(spec, first), config.exampleChars)));
  }
  lines.push("", "Responses:");
  for (const reply of op.replies) {
    lines.push(`  ${reply.status} ${oneLine(reply.description, 160)}`.trimEnd());
    const content = reply.contents[0];
    if (content) lines.push(`    ${content.type}`, indent(schemaText(spec, config, content), 6));
  }
  const shown = op.replies
    .filter((reply) => reply.contents.length > 0)
    .slice(0, config.examplesShown);
  for (const reply of shown) {
    const content = reply.contents[0];
    if (content)
      lines.push(
        "",
        `Example ${reply.status}:`,
        indent(clip(exampleText(spec, content), config.exampleChars), 2),
      );
  }
  lines.push("", "curl:", indent(curl(build(op, draft), op, spec, config), 2));
  return lines.join("\n");
}

const indent = (value: string, by = 4) =>
  value
    .split("\n")
    .map((line) => `${" ".repeat(by)}${line}`)
    .join("\n");
