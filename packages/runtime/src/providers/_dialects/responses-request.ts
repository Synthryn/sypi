import {
  MAX_CONTROL_FRAME_BYTES,
  MAX_CONTROL_NESTING,
  parseControlFrame,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { object } from "./responses-protocol.ts";

interface JsonSnapshotBudget {
  bytes: number;
}

function reserveJson(budget: JsonSnapshotBudget, size: number): void {
  if (budget.bytes + size > MAX_CONTROL_FRAME_BYTES - 1) {
    throw new TypeError("request exceeds the JSON size limit");
  }
  budget.bytes += size;
}

function jsonStringBytes(value: string): number {
  let serializedBytes = 2;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x22 || code === 0x5c) serializedBytes += 2;
    else if (code < 0x20) {
      serializedBytes +=
        code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new TypeError("request strings must be valid Unicode");
      serializedBytes += 4;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError("request strings must be valid Unicode");
    } else serializedBytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (serializedBytes > MAX_CONTROL_FRAME_BYTES - 1)
      throw new TypeError("request exceeds the JSON size limit");
  }
  return serializedBytes;
}

export function snapshotJson(
  value: unknown,
  depth = 0,
  active = new Set<object>(),
  budget: JsonSnapshotBudget = { bytes: 0 },
): ControlValue {
  if (value === null) {
    reserveJson(budget, 4);
    return value;
  }
  if (typeof value === "boolean") {
    reserveJson(budget, value ? 4 : 5);
    return value;
  }
  if (typeof value === "string") {
    reserveJson(budget, jsonStringBytes(value));
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError("request must contain only finite safe JSON numbers");
    }
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError("request must contain only JSON numbers");
    reserveJson(budget, encoded.length);
    return value;
  }
  if (typeof value !== "object" || depth >= MAX_CONTROL_NESTING || active.has(value)) {
    throw new TypeError("request must be bounded JSON data");
  }

  active.add(value);
  try {
    if (Array.isArray(value)) {
      if (
        Object.getPrototypeOf(value) !== Array.prototype ||
        value.length > MAX_CONTROL_FRAME_BYTES ||
        Reflect.ownKeys(value).length !== value.length + 1
      ) {
        throw new TypeError("request arrays must be dense JSON arrays");
      }
      reserveJson(budget, 2 + Math.max(0, value.length - 1));
      const result: ControlValue[] = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
          throw new TypeError("request arrays must be dense JSON arrays");
        }
        result.push(snapshotJson(descriptor.value, depth + 1, active, budget));
      }
      return result;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("request objects must be plain JSON objects");
    }
    const result: Record<string, ControlValue> = Object.create(null);
    const keys = Reflect.ownKeys(value);
    if (keys.length > MAX_CONTROL_FRAME_BYTES) {
      throw new TypeError("request exceeds the JSON size limit");
    }
    reserveJson(budget, 2 + Math.max(0, keys.length - 1));
    for (const key of keys) {
      if (typeof key !== "string")
        throw new TypeError("request object keys must be bounded strings");
      reserveJson(budget, jsonStringBytes(key) + 1);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("request objects must contain enumerable JSON data only");
      }
      result[key] = snapshotJson(descriptor.value, depth + 1, active, budget);
    }
    return result;
  } finally {
    active.delete(value);
  }
}

export function boundedFrame(value: ControlValue): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("request must be JSON compatible");
  const frame = new TextEncoder().encode(`${json}\n`);
  parseControlFrame(frame);
  return json;
}

export function validateXaiInput(input: unknown): void {
  if (typeof input === "string") return;
  if (!Array.isArray(input)) throw new TypeError("xAI Responses supports text input only");
  for (const item of input) {
    const record = object(item);
    if (!record)
      throw new TypeError("xAI Responses input must contain text or native response items");
    const type = record["type"];
    if (type !== undefined) {
      if (type === "message") {
        const role = record["role"];
        const content = record["content"];
        if (role === "user" && typeof content === "string") continue;
        const textPartType =
          role === "user"
            ? "input_text"
            : role === "assistant" || role === "tool"
              ? "output_text"
              : undefined;
        if (
          textPartType === undefined ||
          !Array.isArray(content) ||
          content.some((part) => {
            const textPart = object(part);
            return textPart?.["type"] !== textPartType || typeof textPart["text"] !== "string";
          })
        ) {
          throw new TypeError("xAI Responses message content must be text-only");
        }
        continue;
      }
      if (type !== "function_call" && type !== "function_call_output" && type !== "reasoning") {
        throw new TypeError("xAI Responses does not support this native item or modality");
      }
      continue;
    }
    if (record["role"] !== "user" && record["role"] !== "assistant") {
      throw new TypeError("xAI Responses supports user and assistant text input only");
    }
    const content = record["content"];
    if (typeof content === "string") continue;
    if (
      !Array.isArray(content) ||
      content.some((part) => {
        const textPart = object(part);
        return textPart?.["type"] !== "input_text" || typeof textPart["text"] !== "string";
      })
    ) {
      throw new TypeError("xAI Responses supports text input only");
    }
  }
}

function metaCallId(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) {
    throw new TypeError("Meta Responses call_id must contain 1 to 64 characters");
  }
  return value;
}

function metaToolName(value: unknown): void {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 64 ||
    !/^[A-Za-z0-9_.-]+$/u.test(value) ||
    (value.match(/\./gu)?.length ?? 0) > 1
  ) {
    throw new TypeError("Meta Responses function name is unsupported");
  }
}

function metaMessage(value: Record<string, unknown>, output: boolean): void {
  const role = value["role"];
  if ((role !== "user" && role !== "assistant") || (output && role !== "assistant")) {
    throw new TypeError("Meta Responses message role is unsupported");
  }
  if (Object.hasOwn(value, "phase")) {
    if (
      role !== "assistant" ||
      (value["phase"] !== "commentary" && (output || value["phase"] !== "final_answer"))
    ) {
      throw new TypeError("Meta Responses message phase is unsupported");
    }
  }
  const content = value["content"];
  if (typeof content === "string" && !output) return;
  if (!Array.isArray(content) || (output && typeof content === "string")) {
    throw new TypeError("Meta Responses text-only message content is required");
  }
  for (const part of content) {
    const block = object(part);
    const expectedType = role === "user" ? "input_text" : "output_text";
    if (block?.["type"] !== expectedType || typeof block["text"] !== "string") {
      throw new TypeError("Meta Responses text-only message content is required");
    }
    if (Object.hasOwn(block, "annotations") && !Array.isArray(block["annotations"])) {
      throw new TypeError("Meta Responses text annotations are malformed");
    }
  }
}

export function validateMetaItems(
  input: unknown,
  options: { readonly output: boolean; readonly requireCallResults: boolean },
): ControlValue[] | undefined {
  if (typeof input === "string" && !options.output) return undefined;
  if (!Array.isArray(input))
    throw new TypeError("Meta Responses input must be text or native items");
  const items: ControlValue[] = [];
  const itemIds = new Set<string>();
  const callIds = new Set<string>();
  const pendingCalls = new Set<string>();
  const assistantText: Record<string, unknown>[] = [];
  let needsAssistantAfterReasoning = false;
  for (const raw of input) {
    const item = object(raw);
    if (!item) throw new TypeError("Meta Responses input item is malformed");
    const type = item["type"];
    const id = item["id"];
    if (id === undefined) {
      if (options.output) throw new TypeError("Meta Responses item identity is malformed");
    } else {
      if (typeof id !== "string" || id.length === 0 || id.length > 256 || itemIds.has(id)) {
        throw new TypeError("Meta Responses item identity is malformed");
      }
      itemIds.add(id);
    }
    if (item["status"] !== undefined && item["status"] !== "completed") {
      throw new TypeError("Meta Responses input contains an incomplete item");
    }
    if (type === "reasoning") {
      const encrypted = item["encrypted_content"];
      if (typeof encrypted !== "string" || encrypted.length === 0) {
        throw new TypeError("Meta Responses reasoning item is missing encrypted content");
      }
      if (item["summary"] !== undefined && !Array.isArray(item["summary"])) {
        throw new TypeError("Meta Responses reasoning summary is malformed");
      }
      if (needsAssistantAfterReasoning) {
        throw new TypeError("Meta Responses reasoning items are out of order");
      }
      needsAssistantAfterReasoning = true;
      items.push(
        !options.output && item["summary"] === undefined
          ? ({ ...item, summary: [] } as ControlValue)
          : (raw as ControlValue),
      );
      continue;
    }
    if (type === "function_call") {
      const callId = metaCallId(item["call_id"]);
      metaToolName(item["name"]);
      const args = item["arguments"];
      if (typeof args !== "string") {
        throw new TypeError("Meta Responses function arguments are malformed");
      }
      const parsed = parseControlFrame(new TextEncoder().encode(`${args}\n`)).value;
      if (!object(parsed))
        throw new TypeError("Meta Responses function arguments must be an object");
      if (callIds.has(callId)) throw new TypeError("Meta Responses call identity is duplicated");
      callIds.add(callId);
      if (!options.output) pendingCalls.add(callId);
      if (needsAssistantAfterReasoning) needsAssistantAfterReasoning = false;
      for (const message of assistantText) {
        if (message["phase"] !== "commentary") {
          throw new TypeError("Meta Responses assistant text before a call must be commentary");
        }
      }
      assistantText.length = 0;
      items.push(raw as ControlValue);
      continue;
    }
    if (type === "function_call_output") {
      if (options.output || needsAssistantAfterReasoning) {
        throw new TypeError("Meta Responses function output is out of order");
      }
      const callId = metaCallId(item["call_id"]);
      if (typeof item["output"] !== "string" || !pendingCalls.delete(callId)) {
        throw new TypeError("Meta Responses function call/output pairing is incomplete");
      }
      assistantText.length = 0;
      items.push(raw as ControlValue);
      continue;
    }
    if (type === "message" || (type === undefined && !options.output)) {
      if (needsAssistantAfterReasoning && item["role"] !== "assistant") {
        throw new TypeError("Meta Responses reasoning must precede an assistant item");
      }
      metaMessage(item, options.output);
      if (needsAssistantAfterReasoning) needsAssistantAfterReasoning = false;
      if (item["role"] === "user") assistantText.length = 0;
      else if (
        (typeof item["content"] === "string" && item["content"] !== "") ||
        (Array.isArray(item["content"]) &&
          item["content"].some((part) => {
            const block = object(part);
            return block?.["type"] === "output_text" && block["text"] !== "";
          }))
      ) {
        assistantText.push(item);
      }
      items.push(raw as ControlValue);
      continue;
    }
    throw new TypeError("Meta Responses input item type is unsupported");
  }
  if (needsAssistantAfterReasoning) {
    throw new TypeError("Meta Responses reasoning item has no following assistant item");
  }
  if (options.requireCallResults && pendingCalls.size > 0) {
    throw new TypeError("Meta Responses function call/output pairing is incomplete");
  }
  return items;
}

export function validateXaiTools(tools: unknown): void {
  if (tools === undefined) return;
  if (!Array.isArray(tools))
    throw new TypeError("xAI Responses accepts client function tools only");
  for (const tool of tools) {
    const definition = object(tool);
    if (
      !definition ||
      definition["type"] !== "function" ||
      (definition["description"] !== undefined && typeof definition["description"] !== "string") ||
      typeof definition["name"] !== "string" ||
      !object(definition["parameters"]) ||
      Object.keys(definition).some(
        (key) => !["type", "name", "description", "parameters"].includes(key),
      )
    ) {
      throw new TypeError("xAI Responses accepts documented client function tools only");
    }
    const parameters = object(definition["parameters"]);
    if (parameters?.["type"] !== "object") {
      throw new TypeError("xAI function parameters must use an object schema");
    }
  }
}

export function validateMetaTools(tools: unknown): void {
  if (tools === undefined) return;
  if (!Array.isArray(tools)) {
    throw new TypeError("Meta Responses accepts client function tools only");
  }
  for (const tool of tools) {
    const definition = object(tool);
    if (
      !definition ||
      definition["type"] !== "function" ||
      typeof definition["name"] !== "string" ||
      !object(definition["parameters"]) ||
      (definition["description"] !== undefined && typeof definition["description"] !== "string") ||
      (definition["strict"] !== undefined && typeof definition["strict"] !== "boolean") ||
      Object.keys(definition).some(
        (key) => !["type", "name", "description", "parameters", "strict"].includes(key),
      )
    ) {
      throw new TypeError("Meta Responses accepts documented client function tools only");
    }
    metaToolName(definition["name"]);
    if (object(definition["parameters"])?.["type"] !== "object") {
      throw new TypeError("Meta Responses function parameters must use an object schema");
    }
  }
}
