import { oneOf } from "./value-guards.ts";
import type { PluginHostHandler, PluginHostJson } from "./plugin-host-contract.ts";
import type { ContributionReference } from "./plugin-contribution-contract.ts";

export interface PluginSelector {
  readonly origin: string;
  readonly packageId: string;
  readonly contributionId: string;
}
export type PluginLoopChoice =
  | { readonly kind: "core" }
  | { readonly kind: "extension"; readonly selector: PluginSelector };
export type PluginProviderChoice =
  | { readonly kind: "core"; readonly bindingId: string }
  | { readonly kind: "extension"; readonly selector: PluginSelector; readonly bindingId: string };
export type PluginLayoutSlot = "top" | "bottom" | "left" | "right" | "main-replacement";
export interface PluginSlotSelection {
  readonly slot: PluginLayoutSlot;
  readonly contents: readonly (PluginSelector & { readonly expanded?: boolean })[];
  readonly collapsed: boolean;
}
export interface PluginHostSelections {
  readonly loop: PluginLoopChoice;
  readonly tools: readonly PluginSelector[];
}
type ToolSchemaType = "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";
export type ToolSchema =
  | ToolSchemaSingle
  | {
      readonly type: readonly ToolSchemaType[];
      readonly properties?: Readonly<Record<string, ToolSchema>>;
      readonly required?: readonly string[];
      readonly additionalProperties?: false;
      readonly items?: ToolSchema;
      readonly maxItems?: number;
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly pattern?: string;
      readonly minimum?: number;
      readonly maximum?: number;
      readonly enum?: readonly (string | number | boolean | null)[];
      readonly description?: string;
    };
type ToolSchemaSingle =
  | {
      readonly type: "object";
      readonly properties: Readonly<Record<string, ToolSchema>>;
      readonly required: readonly string[];
      readonly additionalProperties: false;
      readonly description?: string;
    }
  | {
      readonly type: "array";
      readonly items: ToolSchema;
      readonly maxItems: number;
      readonly description?: string;
    }
  | {
      readonly type: "string";
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly pattern?: string;
      readonly enum?: readonly string[];
      readonly description?: string;
    }
  | {
      readonly type: "number" | "integer";
      readonly minimum?: number;
      readonly maximum?: number;
      readonly enum?: readonly number[];
      readonly description?: string;
    }
  | { readonly type: "boolean"; readonly enum?: readonly boolean[]; readonly description?: string }
  | { readonly type: "null"; readonly description?: string };
export type ToolTarget =
  | { readonly kind: "core"; readonly id: string }
  | { readonly kind: "extension"; readonly reference: ContributionReference }
  | { readonly kind: "mcp"; readonly selectionId: string; readonly toolId: string };
export interface PluginToolResult {
  readonly status: "completed" | "refused" | "failed" | "cancelled" | "unknown";
  readonly text: string;
  readonly artifacts: readonly string[];
}
export type TurnMessage =
  | { readonly kind: "user" | "assistant" | "system"; readonly text: string }
  | {
      readonly kind: "tool-call";
      readonly callId: string;
      readonly tool: ToolTarget;
      readonly arguments: PluginHostJson;
    }
  | { readonly kind: "tool-result"; readonly callId: string; readonly result: PluginToolResult };
export interface ToolOffer {
  readonly target: ToolTarget;
  readonly alias: string;
  readonly description: string;
  readonly inputSchema: ToolSchema;
  readonly schemaRevision: string;
}
export interface ModelOptions {
  readonly effort: string | null;
  readonly maxOutputTokens: number;
}
export interface ModelOffer {
  readonly modelId: string;
  readonly capabilities: readonly string[];
  readonly options: { readonly effort: readonly string[]; readonly maxOutputTokens: number };
}
export interface LoopInput {
  readonly turnId: string;
  readonly contextRevision: string;
  readonly conversation: readonly TurnMessage[];
  readonly tools: readonly ToolOffer[];
  readonly model: ModelOffer;
  readonly limits: { readonly modelCalls: number; readonly toolCalls: number };
}
export type LoopOutput =
  | { readonly status: "completed"; readonly finalText: string }
  | { readonly status: "needs-input"; readonly question: string }
  | { readonly status: "failed"; readonly reason: string };
export interface ProviderPrepareInput {
  readonly requestId: string;
  readonly modelId: string;
  readonly messages: readonly TurnMessage[];
  readonly tools: readonly ToolOffer[];
  readonly options: ModelOptions;
}
export interface ProviderPrepareOutput {
  readonly modelId: string;
  readonly messages: readonly TurnMessage[];
  readonly options: ModelOptions;
}
export interface ProviderCompleteInput {
  readonly requestId: string;
  readonly output: readonly TurnMessage[];
  readonly finish: "complete" | "tool-calls" | "limit";
}
export interface ProviderCompleteOutput {
  readonly output: readonly TurnMessage[];
}
export interface PluginModelDeclaration {
  readonly id: string;
  readonly label: string;
  readonly contextTokens: number;
  readonly maxOutputTokens: number;
  readonly efforts: readonly string[];
}
export interface PluginLoopDescriptor {
  readonly kind: "loop";
  readonly contributionId: string;
  readonly label: string;
  readonly handler: PluginHostHandler;
  readonly inputContract: "turn.loop.input.v1";
  readonly outputContract: "turn.loop.output.v1";
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function bound(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}
/** Closed, non-executable schema subset. No references, coercion or remote fetching. */
export function isToolSchema(value: unknown, root = true, depth = 0): value is ToolSchema {
  if (!object(value) || depth > 12 || (root && value["type"] !== "object")) return false;
  if (
    value["description"] !== undefined &&
    (typeof value["description"] !== "string" || value["description"].length > 4096)
  )
    return false;
  const common = ["type", "description"];
  const exact = (...allowed: string[]) =>
    Object.keys(value).every((key) => [...common, ...allowed].includes(key));
  if (Array.isArray(value["type"])) {
    const types: unknown[] = value["type"];
    return (
      !root &&
      types.length > 0 &&
      types.length <= 7 &&
      new Set(types).size === types.length &&
      types.every((type) =>
        isToolSchema(
          type === "null" && types.length > 1 ? { type } : { ...value, type },
          false,
          depth,
        ),
      )
    );
  }
  switch (value["type"]) {
    case "object": {
      const properties = value["properties"],
        required = value["required"];
      return (
        exact("properties", "required", "additionalProperties") &&
        value["additionalProperties"] === false &&
        object(properties) &&
        Object.keys(properties).length <= 128 &&
        Object.entries(properties).every(
          ([key, child]) =>
            key.length > 0 &&
            key.length <= 256 &&
            !["__proto__", "constructor", "prototype"].includes(key) &&
            isToolSchema(child, false, depth + 1),
        ) &&
        Array.isArray(required) &&
        required.length <= 128 &&
        new Set(required).size === required.length &&
        required.every((key) => typeof key === "string" && Object.hasOwn(properties, key))
      );
    }
    case "array":
      return (
        exact("items", "maxItems") &&
        bound(value["maxItems"], 4096) &&
        isToolSchema(value["items"], false, depth + 1)
      );
    case "string":
      return (
        exact("minLength", "maxLength", "pattern", "enum") &&
        (value["minLength"] === undefined || bound(value["minLength"], Number.MAX_SAFE_INTEGER)) &&
        (value["maxLength"] === undefined || bound(value["maxLength"], Number.MAX_SAFE_INTEGER)) &&
        !(
          typeof value["minLength"] === "number" &&
          typeof value["maxLength"] === "number" &&
          value["minLength"] > value["maxLength"]
        ) &&
        (value["pattern"] === undefined || validPattern(value["pattern"])) &&
        (value["enum"] === undefined ||
          (Array.isArray(value["enum"]) &&
            value["enum"].length > 0 &&
            value["enum"].length <= 128 &&
            value["enum"].every(
              (item) =>
                typeof item === "string" &&
                (typeof value["minLength"] !== "number" || item.length >= value["minLength"]) &&
                (typeof value["maxLength"] !== "number" || item.length <= value["maxLength"]),
            )))
      );
    case "integer":
    case "number":
      return (
        exact("minimum", "maximum", "enum") &&
        [value["minimum"], value["maximum"]].every(
          (item) => item === undefined || (typeof item === "number" && Number.isSafeInteger(item)),
        ) &&
        !(
          typeof value["minimum"] === "number" &&
          typeof value["maximum"] === "number" &&
          value["minimum"] > value["maximum"]
        ) &&
        (value["enum"] === undefined ||
          (Array.isArray(value["enum"]) &&
            value["enum"].length > 0 &&
            value["enum"].length <= 128 &&
            value["enum"].every(
              (item) =>
                typeof item === "number" &&
                Number.isSafeInteger(item) &&
                (typeof value["minimum"] !== "number" || item >= value["minimum"]) &&
                (typeof value["maximum"] !== "number" || item <= value["maximum"]),
            )))
      );
    case "boolean":
      return (
        exact("enum") &&
        (value["enum"] === undefined ||
          (Array.isArray(value["enum"]) &&
            value["enum"].length > 0 &&
            value["enum"].length <= 2 &&
            value["enum"].every((item) => typeof item === "boolean")))
      );
    case "null":
      return exact();
    default:
      return false;
  }
}
function validPattern(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    return new RegExp(value).source.length >= 0;
  } catch {
    return false;
  }
}
/** A schema whose `type` names one JSON type rather than a list of alternatives. */
function isToolSchemaSingle(schema: { readonly type: unknown }): schema is ToolSchemaSingle {
  return !Array.isArray(schema.type);
}
export function matchesToolSchema(schema: ToolSchema, value: unknown): boolean {
  if (!isToolSchemaSingle(schema))
    return schema.type.some((type) => {
      const candidate = { ...schema, type };
      return isToolSchemaSingle(candidate) && matchesToolSchema(candidate, value);
    });
  const single = schema;
  switch (single.type) {
    case "object":
      return (
        object(value) &&
        single.required.every((key) => Object.hasOwn(value, key)) &&
        Object.entries(value).every(
          ([key, child]) =>
            Object.hasOwn(single.properties, key) &&
            single.properties[key] !== undefined &&
            matchesToolSchema(single.properties[key], child),
        )
      );
    case "array":
      return (
        Array.isArray(value) &&
        value.length <= single.maxItems &&
        value.every((child) => matchesToolSchema(single.items, child))
      );
    case "string":
      return (
        typeof value === "string" &&
        (single.minLength === undefined || value.length >= single.minLength) &&
        (single.maxLength === undefined || value.length <= single.maxLength) &&
        (single.pattern === undefined || new RegExp(single.pattern).test(value)) &&
        (!single.enum || single.enum.includes(value))
      );
    case "number":
    case "integer":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        (single.type !== "integer" || Number.isSafeInteger(value)) &&
        (single.minimum === undefined || value >= single.minimum) &&
        (single.maximum === undefined || value <= single.maximum) &&
        (!single.enum || single.enum.includes(value))
      );
    case "boolean":
      return typeof value === "boolean" && (!single.enum || single.enum.includes(value));
    case "null":
      return value === null;
  }
}

function id(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 31 || code === 127) return false;
  }
  return true;
}
function keys(value: Record<string, unknown>, names: readonly string[]): boolean {
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}
export function isPluginSelector(value: unknown): value is PluginSelector {
  return (
    object(value) &&
    keys(value, ["origin", "packageId", "contributionId"]) &&
    id(value["origin"]) &&
    id(value["packageId"]) &&
    id(value["contributionId"])
  );
}
export function isPluginLoopChoice(value: unknown): value is PluginLoopChoice {
  return (
    object(value) &&
    (value["kind"] === "core"
      ? keys(value, ["kind"])
      : value["kind"] === "extension" &&
        keys(value, ["kind", "selector"]) &&
        isPluginSelector(value["selector"]))
  );
}
export function isPluginProviderChoice(value: unknown): value is PluginProviderChoice {
  return (
    object(value) &&
    id(value["bindingId"]) &&
    (value["kind"] === "core"
      ? keys(value, ["kind", "bindingId"])
      : value["kind"] === "extension" &&
        keys(value, ["kind", "selector", "bindingId"]) &&
        isPluginSelector(value["selector"]))
  );
}
export function isPluginHostSelections(value: unknown): value is PluginHostSelections {
  return (
    object(value) &&
    keys(value, ["loop", "tools"]) &&
    isPluginLoopChoice(value["loop"]) &&
    Array.isArray(value["tools"]) &&
    value["tools"].length <= 32 &&
    value["tools"].every(isPluginSelector) &&
    new Set(
      value["tools"].map((selector) =>
        JSON.stringify([selector.origin, selector.packageId, selector.contributionId]),
      ),
    ).size === value["tools"].length
  );
}
export function isPluginSlotSelections(value: unknown): value is readonly PluginSlotSelection[] {
  return (
    Array.isArray(value) &&
    value.length <= 5 &&
    new Set(value.map((item: unknown) => (object(item) ? item["slot"] : undefined))).size ===
      value.length &&
    value.every(
      (item: unknown) =>
        object(item) &&
        keys(item, ["slot", "contents", "collapsed"]) &&
        oneOf(["top", "bottom", "left", "right", "main-replacement"], item["slot"]) &&
        typeof item["collapsed"] === "boolean" &&
        Array.isArray(item["contents"]) &&
        item["contents"].length <= (item["slot"] === "main-replacement" ? 1 : 16) &&
        item["contents"].every(
          (selector: unknown) =>
            object(selector) &&
            (Object.hasOwn(selector, "expanded")
              ? typeof selector["expanded"] === "boolean" &&
                isPluginSelector(
                  Object.fromEntries(
                    Object.entries(selector).filter(([key]) => key !== "expanded"),
                  ),
                )
              : isPluginSelector(selector)),
        ) &&
        new Set(
          item["contents"].map((selector) =>
            JSON.stringify([selector.origin, selector.packageId, selector.contributionId]),
          ),
        ).size === item["contents"].length,
    )
  );
}

/** Part-2 turn service ABI. Part 1 does not advertise or admit these managed effects. */
export type PluginTurnEffectSpec =
  | {
      readonly kind: "model.request";
      readonly turnId: string;
      readonly contextRevision: string;
      readonly messages: readonly TurnMessage[];
      readonly tools: readonly ToolTarget[];
      readonly options: ModelOptions;
    }
  | {
      readonly kind: "tool.call";
      readonly turnId: string;
      readonly callId: string;
      readonly tool: ToolTarget;
      readonly arguments: PluginHostJson;
    };
export type PluginTurnEffectValue =
  | {
      readonly requestId: string;
      readonly contextRevision: string;
      readonly output: readonly TurnMessage[];
      readonly usage: { readonly inputTokens: number | null; readonly outputTokens: number | null };
      readonly finish: "complete" | "tool-calls" | "limit";
    }
  | {
      readonly callId: string;
      readonly contextRevision: string;
      readonly result: PluginToolResult;
    };
export interface PluginTurnMethodMap {
  readonly "host.turn.snapshot": {
    readonly params: {
      readonly instanceId: string;
      readonly occurrenceId: string;
      readonly turnId: string;
      readonly expectedContextRevision: string;
    };
    readonly result: {
      readonly turnId: string;
      readonly contextRevision: string;
      readonly conversation: readonly TurnMessage[];
      readonly tools: readonly ToolOffer[];
      readonly model: ModelOffer;
    };
  };
}
export interface PluginCustomizationHandlerMap {
  readonly "turn.loop.input.v1": { readonly input: LoopInput; readonly output: LoopOutput };
  readonly "provider.prepare.input.v1": {
    readonly input: ProviderPrepareInput;
    readonly output: ProviderPrepareOutput;
  };
  readonly "provider.complete.input.v1": {
    readonly input: ProviderCompleteInput;
    readonly output: ProviderCompleteOutput;
  };
}
