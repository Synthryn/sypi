import { type ControlObject, type ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  type CurrentMcpCatalogueFamily,
  type CurrentMcpContextFamily,
  type CurrentMcpCatalogueProvenance,
  type CatalogueIdentity,
  type CurrentMcpCatalogueEntry,
} from "./tool-catalogue.ts";

const TASK_SUPPORT = new Set(["forbidden", "optional", "required"]);
const URI_TEMPLATE_OPERATORS = "+#./;?&=,!@|";
const URI_TEMPLATE_VAR_NAME =
  /^(?:[A-Za-z0-9_]|%[A-Fa-f0-9]{2})(?:\.?(?:[A-Za-z0-9_]|%[A-Fa-f0-9]{2}))*$/;
const URI_TEMPLATE_PREFIX = /^[1-9][0-9]{0,3}$/;

export function object(value: ControlValue | undefined): ControlObject | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as ControlObject;
}

function optionalString(value: ControlObject, field: string): boolean {
  return !Object.hasOwn(value, field) || typeof value[field] === "string";
}

function inputSchema(value: ControlValue | undefined): value is ControlObject {
  const schema = object(value);
  if (!schema || schema["type"] !== "object" || !optionalString(schema, "$schema")) return false;

  if (Object.hasOwn(schema, "properties")) {
    const properties = object(schema["properties"]);
    if (
      !properties ||
      Object.values(properties).some((property) => object(property) === undefined)
    ) {
      return false;
    }
  }
  if (Object.hasOwn(schema, "required")) {
    const required = schema["required"];
    if (
      !Array.isArray(required) ||
      required.some((name) => typeof name !== "string") ||
      new Set(required).size !== required.length
    ) {
      return false;
    }
  }
  return true;
}

function validIcons(value: ControlValue | undefined): boolean {
  if (!Array.isArray(value)) return false;
  return value.every((entry) => {
    const icon = object(entry);
    if (!icon || typeof icon["src"] !== "string" || icon["src"].length === 0) return false;
    if (!optionalString(icon, "mimeType")) return false;
    if (
      Object.hasOwn(icon, "sizes") &&
      (!Array.isArray(icon["sizes"]) || icon["sizes"].some((size) => typeof size !== "string"))
    ) {
      return false;
    }
    return !Object.hasOwn(icon, "theme") || icon["theme"] === "light" || icon["theme"] === "dark";
  });
}

function validAnnotations(value: ControlValue | undefined): boolean {
  const annotations = object(value);
  if (!annotations || !optionalString(annotations, "title")) return false;
  return ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].every(
    (field) => !Object.hasOwn(annotations, field) || typeof annotations[field] === "boolean",
  );
}

function validExecution(value: ControlValue | undefined): boolean {
  const execution = object(value);
  return (
    execution !== undefined &&
    (!Object.hasOwn(execution, "taskSupport") ||
      (typeof execution["taskSupport"] === "string" && TASK_SUPPORT.has(execution["taskSupport"])))
  );
}

function toolDescriptor(value: ControlValue): {
  readonly descriptor: ControlObject;
  readonly name: string;
} {
  const descriptor = object(value);
  const name = descriptor?.["name"];
  if (
    !descriptor ||
    typeof name !== "string" ||
    name.length === 0 ||
    !optionalString(descriptor, "title") ||
    !optionalString(descriptor, "description") ||
    !Object.hasOwn(descriptor, "inputSchema") ||
    !inputSchema(descriptor["inputSchema"]) ||
    (Object.hasOwn(descriptor, "icons") && !validIcons(descriptor["icons"])) ||
    (Object.hasOwn(descriptor, "execution") && !validExecution(descriptor["execution"])) ||
    (Object.hasOwn(descriptor, "outputSchema") && !inputSchema(descriptor["outputSchema"])) ||
    (Object.hasOwn(descriptor, "annotations") && !validAnnotations(descriptor["annotations"])) ||
    (Object.hasOwn(descriptor, "_meta") && object(descriptor["_meta"]) === undefined)
  ) {
    throw new TypeError("MCP server returned an invalid tool descriptor");
  }
  return { descriptor, name };
}

function validResourceUri(value: ControlValue | undefined): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    /[\p{Cc}\s]/u.test(value)
  ) {
    return false;
  }
  try {
    return new URL(value).protocol.length > 1;
  } catch {
    return false;
  }
}

function validUriTemplateVarSpec(value: string): boolean {
  if (value.endsWith("*")) return URI_TEMPLATE_VAR_NAME.test(value.slice(0, -1));
  const modifier = value.lastIndexOf(":");
  return modifier < 0
    ? URI_TEMPLATE_VAR_NAME.test(value)
    : URI_TEMPLATE_VAR_NAME.test(value.slice(0, modifier)) &&
        URI_TEMPLATE_PREFIX.test(value.slice(modifier + 1));
}

function validUriTemplateExpression(value: string): boolean {
  const first = value[0] ?? "";
  const variables = URI_TEMPLATE_OPERATORS.includes(first) ? value.slice(1) : value;
  return variables.length > 0 && variables.split(",").every(validUriTemplateVarSpec);
}

function validUriTemplateLiteral(codePoint: number): boolean {
  return (
    codePoint === 0x21 ||
    (codePoint >= 0x23 && codePoint <= 0x24) ||
    codePoint === 0x26 ||
    (codePoint >= 0x28 && codePoint <= 0x3b) ||
    codePoint === 0x3d ||
    (codePoint >= 0x3f && codePoint <= 0x5b) ||
    codePoint === 0x5d ||
    codePoint === 0x5f ||
    (codePoint >= 0x61 && codePoint <= 0x7a) ||
    codePoint === 0x7e ||
    (codePoint >= 0x00a0 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0xf8ff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfdcf) ||
    (codePoint >= 0xfdf0 && codePoint <= 0xffef) ||
    (codePoint >= 0x10000 && codePoint <= 0xdfffd && codePoint % 0x10000 <= 0xfffd) ||
    (codePoint >= 0xe1000 && codePoint <= 0xefffd) ||
    (codePoint >= 0xf0000 && codePoint <= 0xffffd) ||
    (codePoint >= 0x100000 && codePoint <= 0x10fffd)
  );
}

function validUriTemplate(value: ControlValue | undefined): value is string {
  if (typeof value !== "string" || value.length === 0) return false;

  for (let index = 0; index < value.length;) {
    const character = value.charAt(index);
    if (character === "{") {
      const closingBrace = value.indexOf("}", index + 1);
      if (closingBrace < 0) return false;
      const expression = value.slice(index + 1, closingBrace);
      if (expression.includes("{") || !validUriTemplateExpression(expression)) return false;
      index = closingBrace + 1;
      continue;
    }
    if (character === "}") return false;
    if (character === "%") {
      if (!/^[A-Fa-f0-9]{2}$/.test(value.slice(index + 1, index + 3))) return false;
      index += 3;
      continue;
    }
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) return false;
    if (!validUriTemplateLiteral(codePoint)) return false;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return true;
}

function validResourceAnnotations(value: ControlValue | undefined): boolean {
  const annotations = object(value);
  if (!annotations) return false;
  if (
    Object.hasOwn(annotations, "audience") &&
    (!Array.isArray(annotations["audience"]) ||
      annotations["audience"].some((audience) => audience !== "user" && audience !== "assistant"))
  ) {
    return false;
  }
  if (
    Object.hasOwn(annotations, "priority") &&
    (typeof annotations["priority"] !== "number" ||
      !Number.isFinite(annotations["priority"]) ||
      annotations["priority"] < 0 ||
      annotations["priority"] > 1)
  ) {
    return false;
  }
  if (Object.hasOwn(annotations, "lastModified")) {
    const lastModified = annotations["lastModified"];
    if (
      typeof lastModified !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(lastModified) ||
      !Number.isFinite(Date.parse(lastModified))
    ) {
      return false;
    }
  }
  return true;
}

function validPromptArguments(value: ControlValue | undefined): boolean {
  if (!Array.isArray(value)) return false;
  const names = new Set<string>();
  return value.every((candidate) => {
    const argument = object(candidate);
    const name = argument?.["name"];
    if (
      !argument ||
      typeof name !== "string" ||
      name.length === 0 ||
      !optionalString(argument, "title") ||
      !optionalString(argument, "description") ||
      (Object.hasOwn(argument, "required") && typeof argument["required"] !== "boolean") ||
      names.has(name)
    ) {
      return false;
    }
    names.add(name);
    return true;
  });
}

interface ValidatedCatalogueDescriptor {
  readonly descriptor: ControlObject;
  readonly identity: CatalogueIdentity;
  readonly key: string;
}

export function catalogueDescriptor(
  family: CurrentMcpCatalogueFamily,
  value: ControlValue,
): ValidatedCatalogueDescriptor {
  if (family === "tools") {
    const { descriptor, name } = toolDescriptor(value);
    return { descriptor, identity: { family, name }, key: name };
  }

  const descriptor = object(value);
  const name = descriptor?.["name"];
  if (family === "resources") {
    const uri = descriptor?.["uri"];
    if (
      !descriptor ||
      !validResourceUri(uri) ||
      typeof name !== "string" ||
      name.length === 0 ||
      !optionalString(descriptor, "title") ||
      !optionalString(descriptor, "description") ||
      !optionalString(descriptor, "mimeType") ||
      (Object.hasOwn(descriptor, "size") &&
        (typeof descriptor["size"] !== "number" ||
          !Number.isSafeInteger(descriptor["size"]) ||
          descriptor["size"] < 0)) ||
      (Object.hasOwn(descriptor, "icons") && !validIcons(descriptor["icons"])) ||
      (Object.hasOwn(descriptor, "annotations") &&
        !validResourceAnnotations(descriptor["annotations"])) ||
      (Object.hasOwn(descriptor, "_meta") && object(descriptor["_meta"]) === undefined)
    ) {
      throw new TypeError("MCP server returned an invalid resource descriptor");
    }
    return { descriptor, identity: { family, uri }, key: uri };
  }

  if (family === "resourceTemplates") {
    const uriTemplate = descriptor?.["uriTemplate"];
    if (
      !descriptor ||
      !validUriTemplate(uriTemplate) ||
      typeof name !== "string" ||
      name.length === 0 ||
      !optionalString(descriptor, "title") ||
      !optionalString(descriptor, "description") ||
      !optionalString(descriptor, "mimeType") ||
      (Object.hasOwn(descriptor, "icons") && !validIcons(descriptor["icons"])) ||
      (Object.hasOwn(descriptor, "annotations") &&
        !validResourceAnnotations(descriptor["annotations"])) ||
      (Object.hasOwn(descriptor, "_meta") && object(descriptor["_meta"]) === undefined)
    ) {
      throw new TypeError("MCP server returned an invalid resource template descriptor");
    }
    return { descriptor, identity: { family, uriTemplate }, key: uriTemplate };
  }

  if (
    !descriptor ||
    typeof name !== "string" ||
    name.length === 0 ||
    !optionalString(descriptor, "title") ||
    !optionalString(descriptor, "description") ||
    (Object.hasOwn(descriptor, "icons") && !validIcons(descriptor["icons"])) ||
    (Object.hasOwn(descriptor, "arguments") && !validPromptArguments(descriptor["arguments"])) ||
    (Object.hasOwn(descriptor, "_meta") && object(descriptor["_meta"]) === undefined)
  ) {
    throw new TypeError("MCP server returned an invalid prompt descriptor");
  }
  return { descriptor, identity: { family, name }, key: name };
}

export function catalogueEntry(
  descriptor: ControlObject,
  provenance: CurrentMcpCatalogueProvenance,
  identity: CatalogueIdentity,
): CurrentMcpCatalogueEntry {
  switch (identity.family) {
    case "tools":
      return Object.freeze({
        descriptor,
        provenance: Object.freeze({ ...provenance, ...identity }),
      });
    case "resources":
      return Object.freeze({
        descriptor,
        provenance: Object.freeze({ ...provenance, ...identity }),
      });
    case "resourceTemplates":
      return Object.freeze({
        descriptor,
        provenance: Object.freeze({ ...provenance, ...identity }),
      });
    case "prompts":
      return Object.freeze({
        descriptor,
        provenance: Object.freeze({ ...provenance, ...identity }),
      });
  }
}

export function freezeMetadata(value: ControlValue): ControlValue {
  if (value !== null && typeof value === "object") {
    if (Array.isArray(value)) {
      value.forEach(freezeMetadata);
    } else {
      Object.values(value).forEach((field) => {
        if (field !== undefined) freezeMetadata(field);
      });
    }
    Object.freeze(value);
  }
  return value;
}

function validToolContent(value: ControlValue): boolean {
  const content = object(value);
  if (!content || (Object.hasOwn(content, "_meta") && !object(content["_meta"]))) return false;
  if (Object.hasOwn(content, "annotations")) {
    const annotations = object(content["annotations"]);
    if (
      !annotations ||
      !optionalString(annotations, "lastModified") ||
      (Object.hasOwn(annotations, "audience") &&
        (!Array.isArray(annotations["audience"]) ||
          annotations["audience"].some((role) => role !== "user" && role !== "assistant"))) ||
      (Object.hasOwn(annotations, "priority") &&
        (typeof annotations["priority"] !== "number" ||
          annotations["priority"] < 0 ||
          annotations["priority"] > 1))
    )
      return false;
  }
  switch (content["type"]) {
    case "text":
      return typeof content["text"] === "string";
    case "image":
    case "audio":
      return typeof content["data"] === "string" && typeof content["mimeType"] === "string";
    case "resource_link":
      return (
        validResourceUri(content["uri"]) &&
        typeof content["name"] === "string" &&
        optionalString(content, "title") &&
        optionalString(content, "description") &&
        optionalString(content, "mimeType") &&
        (!Object.hasOwn(content, "icons") || validIcons(content["icons"])) &&
        (!Object.hasOwn(content, "size") ||
          (typeof content["size"] === "number" &&
            Number.isSafeInteger(content["size"]) &&
            content["size"] >= 0))
      );
    case "resource": {
      const resource = object(content["resource"]);
      return (
        resource !== undefined &&
        validResourceUri(resource["uri"]) &&
        optionalString(resource, "mimeType") &&
        (typeof resource["text"] === "string" || typeof resource["blob"] === "string") &&
        (!Object.hasOwn(resource, "_meta") || object(resource["_meta"]) !== undefined)
      );
    }
    default:
      return false;
  }
}

export function captureMcpCatalogueEntry<F extends CurrentMcpCatalogueFamily>(
  family: F,
  value: ControlValue,
  provenance: CurrentMcpCatalogueProvenance,
): CurrentMcpCatalogueEntry<F> {
  const parsed = catalogueDescriptor(family, value);
  return catalogueEntry(
    freezeMetadata(parsed.descriptor) as ControlObject,
    provenance,
    parsed.identity,
  ) as CurrentMcpCatalogueEntry<F>;
}

export function contextCallResult(
  family: CurrentMcpContextFamily,
  value: ControlValue,
): ControlObject | undefined {
  const result = object(value);
  if (!result || (Object.hasOwn(result, "resultType") && result["resultType"] !== "complete"))
    return undefined;
  if (family === "resources") {
    const contents = result["contents"];
    if (
      !Array.isArray(contents) ||
      !contents.every((candidate) => {
        const resource = object(candidate);
        return (
          resource !== undefined &&
          validResourceUri(resource["uri"]) &&
          optionalString(resource, "mimeType") &&
          ((typeof resource["text"] === "string" && !Object.hasOwn(resource, "blob")) ||
            (typeof resource["blob"] === "string" && !Object.hasOwn(resource, "text")))
        );
      })
    )
      return undefined;
  } else {
    const messages = result["messages"];
    if (
      !optionalString(result, "description") ||
      !Array.isArray(messages) ||
      !messages.every((candidate) => {
        const message = object(candidate);
        return (
          message !== undefined &&
          (message["role"] === "user" || message["role"] === "assistant") &&
          message["content"] !== undefined &&
          validToolContent(message["content"])
        );
      })
    )
      return undefined;
  }
  return result;
}

/** A refusal is an answer: the model gets the server's message, not an unknown outcome. */
export function refusedCallResult(error: {
  readonly code: number;
  readonly message: string;
}): ControlObject {
  const text = `MCP error ${error.code}: ${error.message}`;
  return { isError: true, content: [{ type: "text", text }] };
}

export function toolCallResult(value: ControlValue): ControlObject | undefined {
  const result = object(value);
  if (
    !result ||
    !Array.isArray(result["content"]) ||
    !result["content"].every(validToolContent) ||
    (Object.hasOwn(result, "structuredContent") && !object(result["structuredContent"])) ||
    (Object.hasOwn(result, "isError") && typeof result["isError"] !== "boolean") ||
    (Object.hasOwn(result, "_meta") && !object(result["_meta"]))
  )
    return undefined;
  return result;
}
