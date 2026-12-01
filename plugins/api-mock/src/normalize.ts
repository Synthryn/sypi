// The OpenAPI document reader, as the openapi plugin has it: plugins ship standalone, so api-mock keeps its own copy.
import {
  isObj,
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

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown): string[] =>
  list(value).filter((item): item is string => typeof item === "string");

/** The document's own example for a media type, `undefined` when it gives none. */
function exampleIn(media: Obj): unknown {
  if (Object.hasOwn(media, "example")) return media["example"];
  const named = isObj(media["examples"]) ? Object.values(media["examples"])[0] : undefined;
  return isObj(named) && Object.hasOwn(named, "value") ? named["value"] : undefined;
}

function contentsOf(root: unknown, map: unknown): Content[] {
  if (!isObj(map)) return [];
  return Object.entries(map).flatMap(([type, media]) => {
    const found = resolve(root, media);
    return isObj(found) ? [{ type, schema: found["schema"], example: exampleIn(found) }] : [];
  });
}

function paramsOf(root: unknown, value: unknown, swagger: boolean): Param[] {
  return list(value)
    .map((raw) => resolve(root, raw))
    .flatMap((param): Param[] => {
      if (!isObj(param)) return [];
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

/** The server addresses with their variables filled by their defaults. */
function serversOf(value: unknown): string[] {
  return list(value).flatMap((server) => {
    if (!isObj(server) || typeof server["url"] !== "string") return [];
    const variables = isObj(server["variables"]) ? server["variables"] : {};
    return [
      server["url"].replaceAll(/\{(\w+)\}/gu, (whole, name: string) => {
        const variable = variables[name];
        return isObj(variable) && typeof variable["default"] === "string"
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
    : isObj(root["components"])
      ? root["components"]["securitySchemes"]
      : undefined;
  const out: Record<string, Scheme> = {};
  for (const [name, raw] of Object.entries(isObj(defs) ? defs : {})) {
    const def = resolve(root, raw);
    if (!isObj(def)) continue;
    const type = text(def["type"]);
    const scheme = text(def["scheme"]).toLowerCase();
    const where = text(def["in"]);
    const key = text(def["name"]);
    if (type === "http" && scheme === "bearer")
      out[name] = { kind: "bearer", name: "", label: "token in the Authorization header" };
    else if (type === "http" && scheme === "basic")
      out[name] = { kind: "basic", name: "", label: "username and password (HTTP basic)" };
    else if (type === "basic")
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
  const found = params.map((raw) => resolve(root, raw)).filter(isObj);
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
  return Object.entries(isObj(op["responses"]) ? op["responses"] : {}).flatMap(
    ([status, raw]): Reply[] => {
      const reply = resolve(root, raw);
      if (!isObj(reply)) return [];
      let contents = contentsOf(root, reply["content"]);
      if (swagger && reply["schema"] !== undefined) {
        const samples = isObj(reply["examples"]) ? reply["examples"] : {};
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
    : isObj(requestBody)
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
    security: [...new Set(wanted.flatMap((entry) => (isObj(entry) ? Object.keys(entry) : [])))],
    servers,
  };
}

/** A parsed document as a spec; a document that is neither OpenAPI 3 nor Swagger 2 is refused. */
export function normalize(
  value: unknown,
  info: { name: string; path: string; origin: string; untagged: string },
): Spec {
  if (!isObj(value)) throw new Refusal(`${info.name} is not an OpenAPI or Swagger document`);
  const swagger = typeof value["swagger"] === "string" && value["swagger"].startsWith("2");
  const openapi = typeof value["openapi"] === "string" && value["openapi"].startsWith("3");
  if (!swagger && !openapi)
    throw new Refusal(
      `${info.name} is not an OpenAPI 3 or Swagger 2 document (no openapi or swagger version)`,
    );
  const head = isObj(value["info"]) ? value["info"] : {};
  const operations: Operation[] = [];
  for (const [path, raw] of Object.entries(isObj(value["paths"]) ? value["paths"] : {})) {
    const item = resolve(value, raw);
    if (!path.startsWith("/") || !isObj(item)) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (isObj(op))
        operations.push(operation(value, swagger, info.untagged, path, item, method, op));
    }
  }
  const declared = list(value["tags"]).flatMap((tag) => (isObj(tag) ? [text(tag["name"])] : []));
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

/** Reads a spec from its text; JSON when it starts like JSON. */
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
