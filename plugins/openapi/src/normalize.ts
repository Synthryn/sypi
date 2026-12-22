import { isRecord } from "@synthryn/sypi/sdk/host";
import {
  list,
  parseDocument,
  Refusal,
  resolve,
  text,
  type Body,
  type Content,
  type Obj,
  type Operation,
  type Param,
  type Reply,
  type Scheme,
  type Spec,
} from "./spec.ts";

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const PLACES = ["path", "query", "header", "cookie"];

const strings = (value: unknown): string[] =>
  list(value).filter((item): item is string => typeof item === "string");

function exampleIn(media: Obj): unknown {
  if (Object.hasOwn(media, "example")) return media["example"];
  const named = isRecord(media["examples"]) ? Object.values(media["examples"])[0] : undefined;
  return isRecord(named) && Object.hasOwn(named, "value") ? named["value"] : undefined;
}

function contentsOf(root: unknown, map: unknown): Content[] {
  if (!isRecord(map)) return [];
  return Object.entries(map).flatMap(([type, media]) => {
    const found = resolve(root, media);
    return isRecord(found) ? [{ type, schema: found["schema"], example: exampleIn(found) }] : [];
  });
}

function paramsOf(root: unknown, value: unknown, swagger: boolean): Param[] {
  return list(value)
    .map((raw) => resolve(root, raw))
    .flatMap((param): Param[] => {
      if (!isRecord(param)) return [];
      const place = text(param["in"]);
      const name = text(param["name"]);
      if (!PLACES.includes(place) || name === "") return [];
      return [
        {
          name,
          in: place as Param["in"],
          required: place === "path" || param["required"] === true,
          deprecated: param["deprecated"] === true,
          description: text(param["description"]),
          schema: swagger ? param : param["schema"],
          example: Object.hasOwn(param, "example") ? param["example"] : exampleIn(param),
        },
      ];
    });
}

function serversOf(value: unknown): string[] {
  return list(value).flatMap((server) => {
    if (!isRecord(server) || typeof server["url"] !== "string") return [];
    const variables = isRecord(server["variables"]) ? server["variables"] : {};
    return [
      server["url"].replaceAll(/\{(\w+)\}/gu, (whole, name: string) => {
        const variable = variables[name];
        return isRecord(variable) && typeof variable["default"] === "string"
          ? variable["default"]
          : whole;
      }),
    ];
  });
}

function swaggerServers(root: Obj): string[] {
  const host = text(root["host"]);
  const base = text(root["basePath"]);
  if (host === "") return base === "" ? [] : [base];
  const schemes = strings(root["schemes"]);
  return (schemes.length === 0 ? ["https"] : schemes).map((scheme) => `${scheme}://${host}${base}`);
}

function schemesOf(root: Obj, swagger: boolean): Record<string, Scheme> {
  const defs = swagger
    ? root["securityDefinitions"]
    : isRecord(root["components"])
      ? root["components"]["securitySchemes"]
      : undefined;
  const out: Record<string, Scheme> = {};
  for (const [name, raw] of Object.entries(isRecord(defs) ? defs : {})) {
    const def = resolve(root, raw);
    if (!isRecord(def)) continue;
    const type = text(def["type"]);
    const scheme = text(def["scheme"]).toLowerCase();
    const where = text(def["in"]);
    const key = text(def["name"]);
    if (type === "http" && scheme === "bearer")
      out[name] = { kind: "bearer", name: "", label: "token in the Authorization header" };
    else if ((type === "http" && scheme === "basic") || type === "basic")
      out[name] = { kind: "basic", name: "", label: "username and password (HTTP basic)" };
    else if (type === "apiKey" && where === "header")
      out[name] = { kind: "header", name: key, label: `API key in header ${key}` };
    else if (type === "apiKey" && where === "query")
      out[name] = { kind: "query", name: key, label: `API key in query ${key}` };
    else out[name] = { kind: "other", name: "", label: type === "" ? "other" : type };
  }
  return out;
}

/** A Swagger 2 request body: a `body` parameter, or the `formData` ones gathered into one object. */
function swaggerBody(root: Obj, op: Obj, params: readonly unknown[]): Body | undefined {
  const found = params.map((raw) => resolve(root, raw)).filter(isRecord);
  const consumes = strings(op["consumes"] ?? root["consumes"]);
  const body = found.find((param) => param["in"] === "body");
  if (body)
    return {
      required: body["required"] === true,
      description: text(body["description"]),
      contents: (consumes.length === 0 ? ["application/json"] : consumes).map((type) => ({
        type,
        schema: body["schema"],
        example: undefined,
      })),
    };
  const form = found.filter((param) => param["in"] === "formData");
  if (form.length === 0) return undefined;
  const schema = {
    type: "object",
    properties: Object.fromEntries(form.map((param) => [text(param["name"]), param])),
    required: form.filter((param) => param["required"] === true).map((param) => param["name"]),
  };
  return {
    required: form.some((param) => param["required"] === true),
    description: "",
    contents: [
      { type: consumes[0] ?? "application/x-www-form-urlencoded", schema, example: undefined },
    ],
  };
}

function repliesOf(root: Obj, op: Obj, swagger: boolean): Reply[] {
  const produces = strings(op["produces"] ?? root["produces"]);
  return Object.entries(isRecord(op["responses"]) ? op["responses"] : {}).flatMap(
    ([status, raw]): Reply[] => {
      const reply = resolve(root, raw);
      if (!isRecord(reply)) return [];
      let contents = contentsOf(root, reply["content"]);
      if (swagger && reply["schema"] !== undefined) {
        const samples = isRecord(reply["examples"]) ? reply["examples"] : {};
        const types = produces.length === 0 ? ["application/json"] : produces;
        contents = types.map((type) => ({
          type,
          schema: reply["schema"],
          example: samples[type],
        }));
      }
      return [{ status, description: text(reply["description"]), contents }];
    },
  );
}

function operation(
  root: Obj,
  swagger: boolean,
  untagged: string,
  path: string,
  item: Obj,
  method: string,
  op: Obj,
): Operation {
  const shared = list(item["parameters"]);
  const own = list(op["parameters"]);
  const merged = new Map<string, Param>();
  for (const param of [...paramsOf(root, shared, swagger), ...paramsOf(root, own, swagger)])
    merged.set(`${param.in}:${param.name}`, param);
  const requestBody = resolve(root, op["requestBody"]);
  const body = swagger
    ? swaggerBody(root, op, [...shared, ...own])
    : isRecord(requestBody)
      ? {
          required: requestBody["required"] === true,
          description: text(requestBody["description"]),
          contents: contentsOf(root, requestBody["content"]),
        }
      : undefined;
  const wanted = list(op["security"] ?? root["security"]);
  const tags = strings(op["tags"]);
  const upper = method.toUpperCase();
  const servers = serversOf(op["servers"] ?? item["servers"]);
  return {
    key: `${upper} ${path}`,
    id: text(op["operationId"]) || `${upper} ${path}`,
    named: text(op["operationId"]) !== "",
    method: upper,
    path,
    tags: tags.length === 0 ? [untagged] : tags,
    summary: text(op["summary"]),
    description: text(op["description"]),
    deprecated: op["deprecated"] === true,
    params: [...merged.values()],
    body,
    replies: repliesOf(root, op, swagger),
    security: [...new Set(wanted.flatMap((entry) => (isRecord(entry) ? Object.keys(entry) : [])))],
    servers,
  };
}

function normalize(
  value: unknown,
  info: { name: string; path: string; origin: string; untagged: string },
): Spec {
  if (!isRecord(value)) throw new Refusal(`${info.name} is not an OpenAPI or Swagger document`);
  const swagger = typeof value["swagger"] === "string" && value["swagger"].startsWith("2");
  const openapi = typeof value["openapi"] === "string" && value["openapi"].startsWith("3");
  if (!swagger && !openapi)
    throw new Refusal(
      `${info.name} is not an OpenAPI 3 or Swagger 2 document (no openapi or swagger version)`,
    );
  const head = isRecord(value["info"]) ? value["info"] : {};
  const operations: Operation[] = [];
  for (const [path, raw] of Object.entries(isRecord(value["paths"]) ? value["paths"] : {})) {
    const item = resolve(value, raw);
    if (!path.startsWith("/") || !isRecord(item)) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (isRecord(op))
        operations.push(operation(value, swagger, info.untagged, path, item, method, op));
    }
  }
  const declared = list(value["tags"]).flatMap((tag) => (isRecord(tag) ? [text(tag["name"])] : []));
  const used = operations.flatMap((op) => op.tags);
  return {
    name: info.name,
    path: info.path,
    origin: info.origin,
    kind: swagger ? `Swagger ${text(value["swagger"])}` : `OpenAPI ${text(value["openapi"])}`,
    title: text(head["title"]) || info.name,
    version: text(head["version"]),
    description: text(head["description"]),
    servers: swagger ? swaggerServers(value) : serversOf(value["servers"]),
    tags: [...new Set([...declared.filter((tag) => tag !== ""), ...used])].filter((tag) =>
      used.includes(tag),
    ),
    operations,
    schemes: schemesOf(value, swagger),
    root: value,
  };
}

export function readSpec(
  source: string,
  info: { name: string; path: string; origin: string; untagged: string },
): Spec {
  let document: unknown;
  try {
    document = parseDocument(source, source.trimStart().startsWith("{"));
  } catch (error) {
    throw new Refusal(`${info.name} is not valid JSON or YAML: ${String(error).slice(0, 200)}`);
  }
  return normalize(document, info);
}
