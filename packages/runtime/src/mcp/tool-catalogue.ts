import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcId,
  type RpcResponseEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import {
  initializeCurrentMcp,
  type CurrentMcpTransport,
  type McpProtocolVersion,
} from "./current-lifecycle.ts";
import { McpHttpConnectionError } from "./streamable-http-transport.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const MAX_CATALOGUE_PAGES = 32;
const MAX_CATALOGUE_ITEMS = 500;
const MAX_CATALOGUE_BYTES = 4 * MAX_CONTROL_FRAME_BYTES;
const MAX_DISCOVERY_FRAMES = 256;
const DISCOVERY_YIELD_INTERVAL = 16;
const TASK_SUPPORT = new Set(["forbidden", "optional", "required"]);
const URI_TEMPLATE_OPERATORS = "+#./;?&=,!@|";
const URI_TEMPLATE_VAR_NAME =
  /^(?:[A-Za-z0-9_]|%[A-Fa-f0-9]{2})(?:\.?(?:[A-Za-z0-9_]|%[A-Fa-f0-9]{2}))*$/;
const URI_TEMPLATE_PREFIX = /^[1-9][0-9]{0,3}$/;

type CatalogueResponse = Extract<RpcResponseEnvelope, { readonly kind: "response" }>;

export type CurrentMcpCatalogueFamily = "tools" | "resources" | "resourceTemplates" | "prompts";
export type CurrentMcpContextFamily = "resources" | "prompts";
export interface CurrentMcpInvocationInput<F extends "tools" | CurrentMcpContextFamily> {
  readonly entry: CurrentMcpCatalogueEntry<F>;
  readonly arguments: ControlObject;
  readonly authorizeInvocation?: () => boolean;
  readonly signal?: AbortSignal;
}
export type CurrentMcpToolInvocation = CurrentMcpInvocationInput<"tools">;
export type CurrentMcpContextInvocation = CurrentMcpInvocationInput<CurrentMcpContextFamily>;
export type CurrentMcpInvocationResult =
  | { readonly status: "denied" }
  | { readonly status: "completed"; readonly value: ControlObject }
  | { readonly status: "unknown"; readonly diagnostic?: string };

export interface CurrentMcpCatalogueProvenance {
  readonly source: unknown;
  readonly context: unknown;
  readonly account: unknown;
  readonly version: string;
  readonly generation: string | number;
  readonly serverIdentity?: string;
  readonly catalogueRevision?: number;
}

type CatalogueIdentity =
  | { readonly family: "tools"; readonly name: string }
  | { readonly family: "resources"; readonly uri: string }
  | { readonly family: "resourceTemplates"; readonly uriTemplate: string }
  | { readonly family: "prompts"; readonly name: string };

interface CatalogueEntryFor<F extends CurrentMcpCatalogueFamily> {
  /** Peer-supplied JSON metadata. Extensions remain untrusted and are never executed. */
  readonly descriptor: ControlObject;
  readonly provenance: CurrentMcpCatalogueProvenance &
    Extract<CatalogueIdentity, { readonly family: F }>;
}

export type CurrentMcpCatalogueEntry<
  F extends CurrentMcpCatalogueFamily = CurrentMcpCatalogueFamily,
> = F extends CurrentMcpCatalogueFamily ? CatalogueEntryFor<F> : never;

export interface CurrentMcpCatalogueScope {
  readonly protocolVersion?: McpProtocolVersion;
  readonly source: unknown;
  readonly context: unknown;
  readonly account: unknown;
  readonly version: string;
  readonly generation: string | number;
  /** Trusted digest of endpoint/launch, configuration and account reference; never credentials. */
  readonly serverIdentity?: string;
  readonly enabled: boolean;
  /** Abort immediately on disable, revocation, or source replacement. */
  readonly signal: AbortSignal;
  readonly isCurrentAuthority: () => boolean;
  readonly createTransport: (
    signal: AbortSignal,
  ) => CurrentMcpTransport | Promise<CurrentMcpTransport>;
  readonly timeoutMs?: number;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

interface PendingRequest {
  readonly id: RpcId;
  readonly result: Deferred<CatalogueResponse>;
  readonly invocationFamily?: "tools" | "resources" | "prompts";
  acceptedInvocationResult?: ControlObject;
}

interface DiscoveryBudget {
  readonly method: string;
  readonly deadline: number;
  frames: number;
  bytes: number;
}

interface CatalogueState {
  supported: boolean;
  listChanged: boolean;
  revision: number;
  entries?: readonly CurrentMcpCatalogueEntry[];
}
interface ActiveCatalogue extends CatalogueState {
  readonly scope: CurrentMcpCatalogueScope;
  readonly controller: AbortController;
  readonly timeoutMs: number;
  readonly provenance: CurrentMcpCatalogueProvenance;
  ready: boolean;
  subscribe: boolean;
  readonly subscriptions: Set<string>;
  transport?: CurrentMcpTransport;
  closeTransport?: () => void;
  abortListener?: () => void;
  readonly catalogues: Partial<Record<CurrentMcpCatalogueFamily, CatalogueState>>;
  pending?: PendingRequest;
  refresh?: Promise<readonly CurrentMcpCatalogueEntry[]>;
  refreshRevision?: number;
  refreshFamily?: CurrentMcpCatalogueFamily;
  discovery?: DiscoveryBudget;
  invocation?: DiscoveryBudget;
}

const CATALOGUE_FAMILIES = {
  tools: {
    capability: "tools",
    method: "tools/list",
    resultField: "tools",
    label: "tool",
    listChanged: "notifications/tools/list_changed",
  },
  resources: {
    capability: "resources",
    method: "resources/list",
    resultField: "resources",
    label: "resource",
    listChanged: "notifications/resources/list_changed",
  },
  resourceTemplates: {
    capability: "resources",
    method: "resources/templates/list",
    resultField: "resourceTemplates",
    label: "resource template",
    listChanged: "notifications/resources/list_changed",
  },
  prompts: {
    capability: "prompts",
    method: "prompts/list",
    resultField: "prompts",
    label: "prompt",
    listChanged: "notifications/prompts/list_changed",
  },
} satisfies Record<
  CurrentMcpCatalogueFamily,
  {
    readonly capability: string;
    readonly method: string;
    readonly resultField: string;
    readonly label: string;
    readonly listChanged: string;
  }
>;

class CatalogueInvalidatedError extends Error {}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error("MCP tool catalogue stopped");
}

function object(value: ControlValue | undefined): ControlObject | undefined {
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

function catalogueDescriptor(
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

function catalogueEntry(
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

function freezeMetadata(value: ControlValue): ControlValue {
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

function managedTransport(transport: CurrentMcpTransport): {
  readonly transport: CurrentMcpTransport;
  readonly close: () => void;
} {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    transport.close();
  };
  return {
    transport: {
      send: (frame) =>
        closed ? Promise.reject(new Error("MCP transport is closed")) : transport.send(frame),
      receive: () => transport.receive(),
      ...(transport.listen ? { listen: transport.listen.bind(transport) } : {}),
      close,
    },
    close: () => close(),
  };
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

function validTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) {
    throw new RangeError(`MCP tool catalogue timeout must be between 1 and ${MAX_TIMEOUT_MS}ms`);
  }
  return timeout;
}

/** Owns one selected source connection and its metadata and invocation exchanges. */
export class CurrentMcpCatalogue<F extends CurrentMcpCatalogueFamily = CurrentMcpCatalogueFamily> {
  readonly #family: F;
  readonly #allowContextOnly: boolean;
  readonly #onChange: (entries: readonly CurrentMcpCatalogueEntry<F>[] | undefined) => void;
  readonly #onError: (error: Error) => void;
  #active: ActiveCatalogue | undefined;

  constructor(
    family: F,
    options: {
      readonly onChange?: (entries: readonly CurrentMcpCatalogueEntry<F>[] | undefined) => void;
      readonly onError?: (error: Error) => void;
      readonly allowContextOnly?: boolean;
    } = {},
  ) {
    if (!Object.hasOwn(CATALOGUE_FAMILIES, family)) {
      throw new TypeError("MCP catalogue family is not supported");
    }
    this.#family = family;
    this.#allowContextOnly = options.allowContextOnly === true;
    this.#onChange = options.onChange ?? (() => {});
    this.#onError = options.onError ?? (() => {});
  }

  get entries(): readonly CurrentMcpCatalogueEntry<F>[] | undefined {
    const active = this.#active;
    return active && this.#isCurrent(active)
      ? (active.entries as readonly CurrentMcpCatalogueEntry<F>[] | undefined)
      : undefined;
  }

  #state(active: ActiveCatalogue, family: CurrentMcpCatalogueFamily): CatalogueState {
    if (family === this.#family) return active;
    const state = active.catalogues[family];
    if (!state) throw new Error("MCP catalogue family state is unavailable");
    return state;
  }

  get isBusy(): boolean {
    const active = this.#active;
    return Boolean(active && (active.pending || active.refresh || active.invocation));
  }
  get supportsResourceSubscription(): boolean {
    const active = this.#active;
    return active !== undefined && this.#isCurrent(active) && active.subscribe;
  }

  supportsFamily(family: CurrentMcpCatalogueFamily): boolean {
    const active = this.#active;
    return (
      active !== undefined &&
      active.ready &&
      this.#isCurrent(active) &&
      this.#state(active, family).supported
    );
  }

  contextEntries(
    family: CurrentMcpContextFamily,
  ): readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[] | undefined {
    const active = this.#active;
    return active && this.#isCurrent(active)
      ? (this.#state(active, family).entries as
          | readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]
          | undefined)
      : undefined;
  }

  refreshContext(
    family: CurrentMcpContextFamily,
  ): Promise<readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]> {
    const active = this.#active;
    if (!active || !this.supportsFamily(family))
      return Promise.reject(new Error("MCP context family is not advertised or current"));
    return this.#refresh(active, family) as Promise<
      readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]
    >;
  }

  invokeTool(input: CurrentMcpToolInvocation): Promise<CurrentMcpInvocationResult> {
    return this.#invoke("tools", input);
  }

  invokeContext(input: CurrentMcpContextInvocation): Promise<CurrentMcpInvocationResult> {
    return this.#invoke(input.entry.provenance.family, input);
  }

  async #invoke(
    family: "tools" | CurrentMcpContextFamily,
    input: CurrentMcpToolInvocation | CurrentMcpContextInvocation,
  ): Promise<CurrentMcpInvocationResult> {
    const active = this.#active;
    const current = () =>
      input.entry.provenance.family === family &&
      active !== undefined &&
      this.#isCurrent(active) &&
      this.#state(active, family).entries?.includes(input.entry) === true &&
      !input.signal?.aborted;
    if (
      !active ||
      !current() ||
      active.pending ||
      active.refresh ||
      active.invocation ||
      !active.transport
    )
      return { status: "denied" };
    const id = randomUUID();
    if (
      family !== "tools" &&
      (Object.values(input.arguments).some((value) => typeof value !== "string") ||
        (family === "resources" && Object.keys(input.arguments).length !== 0))
    )
      return { status: "denied" };
    const provenance = input.entry.provenance;
    const method =
      family === "tools" ? "tools/call" : family === "resources" ? "resources/read" : "prompts/get";
    const params: ControlObject =
      provenance.family === "resources"
        ? { uri: provenance.uri }
        : { name: provenance.name, arguments: input.arguments };
    const frame = encodeRpcRequest(method, id, params);
    const result = deferred<CatalogueResponse>();
    const pending: PendingRequest = { id, result, invocationFamily: family };
    const budget: DiscoveryBudget = {
      method,
      deadline: performance.now() + active.timeoutMs,
      frames: 0,
      bytes: 0,
    };
    void result.promise.catch(() => {});
    const abort = () => {
      // Cancellation is best effort, never evidence that a remote effect rolled back.
      void active.transport
        ?.send(
          encodeRpcNotification("notifications/cancelled", {
            requestId: id,
            reason: "User cancelled invocation",
          }),
        )
        .catch(() => {});
      this.#stop(active, new Error("MCP invocation cancelled"));
    };
    input.signal?.addEventListener("abort", abort, { once: true });
    let diagnostic: string | undefined;
    try {
      let authorized = false;
      try {
        authorized = input.authorizeInvocation?.() === true;
      } catch {
        /* Deny unavailable authority. */
      }
      if (
        !authorized ||
        !current() ||
        active.pending ||
        active.refresh ||
        active.invocation ||
        !active.transport
      )
        return { status: "denied" };
      this.#countDiscoveryFrame(budget, frame);
      active.invocation = budget;
      active.pending = pending;
      // No asynchronous boundary separates live authorization from the effect send.
      const send = active.transport.send(frame);
      await this.#withTimeout(active, Promise.all([send, result.promise]), method);
    } catch (error) {
      if (error instanceof McpHttpConnectionError) diagnostic = error.message;
      this.#stop(active, new Error("MCP invocation outcome is unknown"));
    } finally {
      input.signal?.removeEventListener("abort", abort);
      if (active.pending === pending) delete active.pending;
      if (active.invocation === budget) delete active.invocation;
    }
    // Completion knowledge survives later revocation, cancellation, and send failure.
    return pending.acceptedInvocationResult
      ? { status: "completed", value: pending.acceptedInvocationResult }
      : { status: "unknown", ...(diagnostic === undefined ? {} : { diagnostic }) };
  }

  async enable(scope: CurrentMcpCatalogueScope): Promise<readonly CurrentMcpCatalogueEntry<F>[]> {
    const { timeoutMs, ...scopeValues } = scope;
    const selectedScope = Object.freeze({
      ...scopeValues,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const closeError = this.disable();
    if (closeError)
      throw new Error("Previous MCP catalogue transport did not close cleanly", {
        cause: closeError,
      });
    if (this.#active)
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue changed during source replacement`,
      );
    if (
      !selectedScope.enabled ||
      selectedScope.signal.aborted ||
      !this.#authorized(selectedScope)
    ) {
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not authorized`,
      );
    }
    if (this.#active)
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue changed during authorization check`,
      );

    const active: ActiveCatalogue = {
      scope: selectedScope,
      controller: new AbortController(),
      timeoutMs: validTimeout(selectedScope.timeoutMs),
      provenance: Object.freeze({
        source: selectedScope.source,
        context: selectedScope.context,
        account: selectedScope.account,
        version: selectedScope.version,
        generation: selectedScope.generation,
        ...(selectedScope.serverIdentity === undefined
          ? {}
          : { serverIdentity: selectedScope.serverIdentity }),
      }),
      ready: false,
      subscribe: false,
      subscriptions: new Set(),
      supported: false,
      catalogues: {},
      listChanged: false,
      revision: 0,
    };
    for (const family of Object.keys(CATALOGUE_FAMILIES) as CurrentMcpCatalogueFamily[]) {
      if (family !== this.#family)
        active.catalogues[family] = { supported: false, listChanged: false, revision: 0 };
    }
    this.#active = active;
    active.abortListener = () => {
      const error =
        selectedScope.signal.reason instanceof Error
          ? selectedScope.signal.reason
          : new Error("MCP catalogue disabled");
      const closeFailure = this.#stop(active, error);
      if (closeFailure) this.#report(closeFailure);
    };
    selectedScope.signal.addEventListener("abort", active.abortListener, { once: true });
    if (selectedScope.signal.aborted) active.abortListener();

    try {
      const rawTransport = await selectedScope.createTransport(active.controller.signal);
      const wrapped = managedTransport(rawTransport);
      if (this.#active !== active) {
        try {
          wrapped.close();
        } catch (error) {
          this.#report(asError(error));
        }
        throw new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
        );
      }
      active.transport = wrapped.transport;
      active.closeTransport = wrapped.close;
      this.#assertCurrent(active);
      const initialization = await initializeCurrentMcp(active.transport, {
        ...(selectedScope.protocolVersion === undefined
          ? {}
          : { protocolVersion: selectedScope.protocolVersion }),
        signal: active.controller.signal,
        timeoutMs: active.timeoutMs,
      });
      this.#assertCurrent(active);
      for (const family of Object.keys(CATALOGUE_FAMILIES) as CurrentMcpCatalogueFamily[]) {
        const state = this.#state(active, family);
        const capability = object(
          initialization.capabilities[CATALOGUE_FAMILIES[family].capability],
        );
        state.supported = capability !== undefined;
        state.listChanged = capability?.["listChanged"] === true;
      }
      active.subscribe = object(initialization.capabilities["resources"])?.["subscribe"] === true;
      if (
        !active.supported &&
        !(
          this.#family === "tools" &&
          this.#allowContextOnly &&
          (this.#state(active, "resources").supported || this.#state(active, "prompts").supported)
        )
      )
        throw new Error(
          `MCP server did not advertise ${CATALOGUE_FAMILIES[this.#family].capability} capability`,
        );
      active.ready = true;
      void this.#readLoop(active);
      if (
        active.subscribe ||
        Object.keys(CATALOGUE_FAMILIES).some(
          (family) => this.#state(active, family as CurrentMcpCatalogueFamily).listChanged,
        )
      )
        await active.transport.listen?.();
      return await this.refresh();
    } catch (error) {
      if (this.#active === active && !(error instanceof CatalogueInvalidatedError)) {
        this.#fail(active, error);
      }
      throw error;
    }
  }

  /** Explicitly refreshes metadata; list-changed notifications never trigger this automatically. */
  refresh(): Promise<readonly CurrentMcpCatalogueEntry<F>[]> {
    const active = this.#active;
    if (!active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(
        new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
        ),
      );
    }
    return this.#refresh(active) as Promise<readonly CurrentMcpCatalogueEntry<F>[]>;
  }

  #refresh(
    active: ActiveCatalogue,
    family: CurrentMcpCatalogueFamily = this.#family,
  ): Promise<readonly CurrentMcpCatalogueEntry[]> {
    if (this.#active !== active || !active.ready || !this.#isCurrent(active) || !active.transport) {
      return Promise.reject(
        new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
        ),
      );
    }
    const state = this.#state(active, family);
    if (active.invocation) {
      return Promise.reject(new Error("MCP catalogue already has an invocation exchange"));
    }
    if (active.refresh) {
      if (active.refreshFamily !== family)
        return Promise.reject(new Error("MCP catalogue discovery is busy"));
      if (active.refreshRevision === state.revision) return active.refresh;
      return active.refresh.catch(() => undefined).then(() => this.#refresh(active, family));
    }

    if (!state.supported) {
      state.entries = Object.freeze([]);
      return Promise.resolve(state.entries);
    }
    const revision = state.revision;
    const discovery: DiscoveryBudget = {
      method: CATALOGUE_FAMILIES[family].method,
      deadline: performance.now() + active.timeoutMs,
      frames: 0,
      bytes: 0,
    };
    active.discovery = discovery;
    const work = this.#loadEntries(active, family, revision, discovery);
    let request: Promise<readonly CurrentMcpCatalogueEntry[]>;
    request = this.#withTimeout(active, work)
      .catch((error: unknown) => {
        if (!(error instanceof CatalogueInvalidatedError) && this.#active === active) {
          this.#fail(active, error);
        }
        throw error;
      })
      .finally(() => {
        if (active.refresh === request) {
          delete active.refresh;
          delete active.refreshRevision;
          delete active.refreshFamily;
        }
        if (active.discovery === discovery) delete active.discovery;
      });
    active.refresh = request;
    active.refreshRevision = revision;
    active.refreshFamily = family;
    return request;
  }

  /** Detaches metadata before closing the caller-owned transport. */
  disable(): Error | undefined {
    return this.#active ? this.#stop(this.#active, new Error("MCP catalogue disabled")) : undefined;
  }

  async #loadEntries(
    active: ActiveCatalogue,
    family: CurrentMcpCatalogueFamily,
    revision: number,
    discovery: DiscoveryBudget,
  ): Promise<readonly CurrentMcpCatalogueEntry[]> {
    const state = this.#state(active, family);
    const entries: CurrentMcpCatalogueEntry[] = [];
    const identities = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_CATALOGUE_PAGES; page++) {
      this.#assertCurrent(active);
      this.#checkDiscovery(discovery);
      const response = await this.#requestPage(active, cursor, discovery);
      this.#assertCurrent(active);
      this.#checkDiscovery(discovery);
      if (state.revision !== revision)
        throw new CatalogueInvalidatedError(
          `MCP ${CATALOGUE_FAMILIES[family].label} list changed during refresh`,
        );
      const contract = CATALOGUE_FAMILIES[family];
      if ("error" in response)
        throw new Error(`MCP ${contract.method} failed: ${response.error.message}`);

      const result = object(response.result);
      const pageEntries = result?.[contract.resultField];
      if (!result || !Array.isArray(pageEntries)) {
        throw new TypeError(`MCP server returned an invalid ${contract.method} result`);
      }
      if (entries.length + pageEntries.length > MAX_CATALOGUE_ITEMS) {
        throw new RangeError(`MCP ${contract.label} catalogue exceeded its item limit`);
      }
      for (const value of pageEntries) {
        this.#checkDiscovery(discovery);
        const { descriptor, identity, key } = catalogueDescriptor(family, value);
        if (
          family === "tools" &&
          ["2024-11-05", "2025-03-26"].includes(active.scope.protocolVersion ?? "") &&
          Object.hasOwn(descriptor, "outputSchema")
        )
          throw new TypeError("Structured MCP tool output requires revision 2025-06-18 or newer");
        if (identities.has(key)) {
          throw new TypeError(
            family === "tools"
              ? "MCP server returned duplicate tool names"
              : `MCP server returned duplicate ${contract.label} identities`,
          );
        }
        identities.add(key);
        entries.push(
          catalogueEntry(
            freezeMetadata(descriptor) as ControlObject,
            {
              ...active.provenance,
              catalogueRevision: revision,
            },
            identity,
          ),
        );
      }

      if (!Object.hasOwn(result, "nextCursor")) break;
      const nextCursor = result["nextCursor"];
      if (typeof nextCursor !== "string" || cursors.has(nextCursor)) {
        throw new TypeError(`MCP server returned an invalid or cyclic ${contract.label} cursor`);
      }
      cursors.add(nextCursor);
      cursor = nextCursor;
      if (page === MAX_CATALOGUE_PAGES - 1) {
        throw new RangeError(`MCP ${contract.label} catalogue exceeded its page limit`);
      }
    }

    this.#assertCurrent(active);
    this.#checkDiscovery(discovery);
    if (state.revision !== revision)
      throw new CatalogueInvalidatedError(
        `MCP ${CATALOGUE_FAMILIES[family].label} list changed during refresh`,
      );
    state.entries = Object.freeze(entries);
    if (family === "resources" && active.subscribe) {
      for (const entry of entries) {
        if (entry.provenance.family !== "resources") continue;
        const uri = entry.provenance.uri;
        if (active.subscriptions.has(uri)) continue;
        if (active.subscriptions.size >= MAX_CATALOGUE_ITEMS)
          throw new RangeError("MCP resource subscription capacity exceeded");
        const id = randomUUID();
        const result = deferred<CatalogueResponse>();
        const pending: PendingRequest = { id, result };
        const transport = active.transport;
        if (!transport) throw new Error("MCP transport unavailable");
        active.pending = pending;
        await transport.send(encodeRpcRequest("resources/subscribe", id, { uri }));
        const response = await result.promise;
        this.#assertCurrent(active);
        if ("error" in response) throw new Error("MCP resource subscription refused");
        active.subscriptions.add(uri);
      }
      if (state.revision !== revision)
        throw new CatalogueInvalidatedError("MCP resource changed during subscription");
    }
    this.#notify(active.entries);
    this.#assertCurrent(active);
    if (state.revision !== revision)
      throw new CatalogueInvalidatedError(
        `MCP ${CATALOGUE_FAMILIES[family].label} list changed during refresh`,
      );
    return state.entries;
  }

  async #requestPage(
    active: ActiveCatalogue,
    cursor: string | undefined,
    discovery: DiscoveryBudget,
  ): Promise<CatalogueResponse> {
    this.#assertCurrent(active);
    this.#checkDiscovery(discovery);
    if (!active.ready || !active.transport || active.pending)
      throw new Error("MCP catalogue already has a pending request");
    const id = randomUUID();
    const frame = encodeRpcRequest(
      discovery.method,
      id,
      cursor === undefined ? undefined : { cursor },
    );
    this.#countDiscoveryFrame(discovery, frame);
    const result = deferred<CatalogueResponse>();
    const pending: PendingRequest = { id, result };
    active.pending = pending;

    try {
      const transport = active.transport;
      const send = Promise.resolve().then(() => transport.send(frame));
      const exchange = Promise.all([send, result.promise]);
      const [_, response] = await exchange;
      this.#assertCurrent(active);
      return response;
    } catch (error) {
      if (active.pending === pending) {
        delete active.pending;
        result.reject(error);
      }
      throw error;
    }
  }

  async #readLoop(active: ActiveCatalogue): Promise<void> {
    let receivedFrames = 0;
    try {
      while (this.#isCurrent(active)) {
        if (!active.transport) return;
        const frame = await active.transport.receive();
        if (!this.#isCurrent(active)) return;
        const discovery = active.discovery ?? active.invocation;
        if (discovery) this.#countDiscoveryFrame(discovery, frame);
        // Idle peer traffic must also yield while a completion is being journaled.
        if (++receivedFrames % DISCOVERY_YIELD_INTERVAL === 0) {
          await yieldToEventLoop();
          if (!this.#isCurrent(active)) return;
          if (discovery) this.#checkDiscovery(discovery);
        }
        const message = parseRpcEnvelope(frame);
        if (message.kind === "response") {
          const pending = active.pending;
          if (!pending) continue;
          if (message.id !== pending.id || typeof message.id !== typeof pending.id) {
            throw new TypeError("JSON-RPC response ID mismatch");
          }
          if (pending.invocationFamily && !("error" in message)) {
            if (
              pending.invocationFamily === "tools" &&
              ["2024-11-05", "2025-03-26"].includes(active.scope.protocolVersion ?? "") &&
              object(message.result) &&
              Object.hasOwn(message.result as ControlObject, "structuredContent")
            )
              throw new TypeError(
                "Structured MCP tool output requires revision 2025-06-18 or newer",
              );
            const value =
              pending.invocationFamily === "tools"
                ? toolCallResult(message.result)
                : contextCallResult(pending.invocationFamily, message.result);
            if (discovery) this.#checkDiscovery(discovery);
            if (value) pending.acceptedInvocationResult = value;
          }
          delete active.pending;
          pending.result.resolve(message);
          continue;
        }
        if (message.kind === "request") {
          if (!active.transport) return;
          if (message.method === "ping") {
            if (message.params !== undefined && object(message.params) === undefined) {
              await active.transport.send(
                encodeRpcResponse(message.id, {
                  error: { code: -32602, message: "Invalid ping parameters" },
                }),
              );
            } else {
              await active.transport.send(encodeRpcResponse(message.id, { result: {} }));
            }
          } else {
            await active.transport.send(
              encodeRpcResponse(message.id, {
                error: {
                  code: -32601,
                  message: `MCP client does not support ${message.method}; no client capability was advertised`,
                },
              }),
            );
          }
          continue;
        }
        if (message.kind === "notification") {
          let changed = false;
          const updatedUri = object(message.params)?.["uri"];
          if (
            message.method === "notifications/resources/updated" &&
            active.subscribe &&
            typeof updatedUri === "string" &&
            active.subscriptions.has(updatedUri)
          ) {
            const state = this.#state(active, "resources");
            state.revision++;
            delete state.entries;
            changed = true;
          }
          for (const family of Object.keys(CATALOGUE_FAMILIES) as CurrentMcpCatalogueFamily[]) {
            const state = this.#state(active, family);
            if (message.method === CATALOGUE_FAMILIES[family].listChanged && state.listChanged) {
              state.revision++;
              delete state.entries;
              changed = true;
            }
          }
          if (changed) this.#notify(active.entries);
          continue;
        }
        throw new TypeError("MCP server sent an unmatched JSON-RPC error");
      }
    } catch (error) {
      if (this.#active === active) this.#fail(active, error);
    }
  }

  async #withTimeout<T>(
    active: ActiveCatalogue,
    work: Promise<T>,
    method: string = CATALOGUE_FAMILIES[this.#family].method,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`MCP ${method} timed out`);
        this.#fail(active, error);
        reject(error);
      }, active.timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  #checkDiscovery(discovery: DiscoveryBudget): void {
    if (performance.now() >= discovery.deadline) {
      throw new Error(`MCP ${discovery.method} timed out`);
    }
  }

  #countDiscoveryFrame(discovery: DiscoveryBudget, frame: Uint8Array): void {
    this.#checkDiscovery(discovery);
    if (++discovery.frames > MAX_DISCOVERY_FRAMES) {
      throw new RangeError(`MCP ${discovery.method} exceeded its frame limit`);
    }
    if (frame.byteLength > MAX_CONTROL_FRAME_BYTES) {
      throw new RangeError(`MCP ${discovery.method} frame exceeded its byte limit`);
    }
    discovery.bytes += frame.byteLength;
    if (discovery.bytes > MAX_CATALOGUE_BYTES) {
      throw new RangeError(`MCP ${discovery.method} exchange exceeded its byte limit`);
    }
  }

  #authorized(scope: CurrentMcpCatalogueScope): boolean {
    try {
      return scope.isCurrentAuthority();
    } catch {
      return false;
    }
  }

  #isCurrent(active: ActiveCatalogue): boolean {
    if (this.#active !== active || active.controller.signal.aborted) return false;
    const authorized = this.#authorized(active.scope);
    if (this.#active !== active || active.controller.signal.aborted) return false;
    if (active.scope.signal.aborted || !authorized) {
      const closeError = this.#stop(
        active,
        new Error(
          `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is no longer authorized`,
        ),
      );
      if (closeError) this.#report(closeError);
      return false;
    }
    return true;
  }

  #assertCurrent(active: ActiveCatalogue): void {
    if (!this.#isCurrent(active)) {
      throw new Error(
        `MCP ${CATALOGUE_FAMILIES[this.#family].label} catalogue is disabled or not current`,
      );
    }
  }

  #stop(active: ActiveCatalogue, reason: Error): Error | undefined {
    if (this.#active !== active) return undefined;
    this.#active = undefined;
    active.revision++;
    active.ready = false;
    delete active.discovery;
    delete active.entries;
    if (active.abortListener)
      active.scope.signal.removeEventListener("abort", active.abortListener);
    if (!active.controller.signal.aborted) active.controller.abort(reason);
    const pending = active.pending;
    delete active.pending;
    pending?.result.reject(reason);
    let closeError: Error | undefined;
    try {
      active.closeTransport?.();
    } catch (error) {
      closeError = asError(error);
    }
    this.#notify(undefined);
    return closeError;
  }

  #fail(active: ActiveCatalogue, cause: unknown): void {
    const error = asError(cause);
    const closeError = this.#stop(active, error);
    this.#report(error);
    if (closeError) this.#report(closeError);
  }

  #notify(entries: readonly CurrentMcpCatalogueEntry[] | undefined): void {
    try {
      this.#onChange(entries as readonly CurrentMcpCatalogueEntry<F>[] | undefined);
    } catch (error) {
      this.#report(asError(error));
    }
  }

  #report(error: Error): void {
    try {
      this.#onError(error);
    } catch {
      // Observer failures cannot restore a disabled source or publish stale metadata.
    }
  }
}
