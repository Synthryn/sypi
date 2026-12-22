import { createHash } from "node:crypto";
import {
  ProtoWriter,
  all,
  first,
  numberOf,
  readFields,
  text,
  textOf,
  type ProtoField,
} from "../_shared/protobuf.ts";
import { object, stringOf } from "../_shared/wire-values.ts";

type Json = Record<string, unknown>;
const ENCODER = new TextEncoder();

/** `google.protobuf.Value` for a JSON value: tool schemas and call arguments travel as these. */
export function encodeValue(value: unknown): ProtoWriter {
  const writer = new ProtoWriter();
  if (value === null || value === undefined) return writer.varint(1, 0);
  if (typeof value === "number") return writer.double(2, Number.isFinite(value) ? value : 0);
  if (typeof value === "string") return writer.string(3, value);
  if (typeof value === "boolean") return writer.varint(4, value);
  if (Array.isArray(value)) {
    const list = new ProtoWriter();
    for (const item of value) list.message(1, encodeValue(item));
    return writer.message(6, list);
  }
  const fields = new ProtoWriter();
  for (const [key, item] of Object.entries(value as Json))
    fields.message(1, new ProtoWriter().string(1, key).message(2, encodeValue(item)));
  return writer.message(5, fields);
}

export function decodeValue(bytes: Uint8Array): unknown {
  const [field] = readFields(bytes);
  if (field === undefined || field.field === 1) return null;
  if (field.field === 2) {
    const view = new DataView(new ArrayBuffer(8));
    view.setBigUint64(0, field.value, true);
    return view.getFloat64(0, true);
  }
  if (field.field === 3) return text(field);
  if (field.field === 4) return field.value !== 0n;
  if (field.field === 6)
    return all(readFields(field.bytes), 1).map((item) => decodeValue(item.bytes));
  if (field.field !== 5) return null;
  const out: Json = {};
  for (const entry of all(readFields(field.bytes), 1)) {
    const pair = readFields(entry.bytes);
    const value = first(pair, 2);
    out[textOf(pair, 1)] = value === undefined ? null : decodeValue(value.bytes);
  }
  return out;
}

export const toolId = (id: string): string => id.replace(/[^\w-]/gu, "_");
const blobId = (data: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(data).digest());
export const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

interface RunInput {
  readonly model: string;
  readonly conversationId: string;
  readonly messageId: string;
}

interface BuiltRun {
  /** The AgentClientMessage that starts the run. */
  readonly message: Uint8Array;
  /** Blobs the run's state refers to; the service asks for them by id. */
  readonly blobs: Map<string, Uint8Array>;
  /** The system prompt, repeated as a rule so a history-bearing root keeps it. */
  readonly rules: readonly string[];
}

/** The text of a message, whose content is a part list once an image is attached. Cursor takes no images, so each says so. */
const textContent = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((part) =>
          object(part)?.["type"] === "image_url"
            ? "[image not sent: Cursor cannot receive images]"
            : stringOf(object(part)?.["text"]),
        )
        .join("\n")
    : stringOf(content);

/**
 * The run request for one Chat Completions body. The service builds the model's prompt from
 * `rootPromptMessagesJson`, a list of blob ids whose blobs are JSON chat messages, so history is
 * replayed as those messages and the newest user message rides in the action.
 */
export function buildRun(body: Json, input: RunInput): BuiltRun {
  const messages = (Array.isArray(body["messages"]) ? body["messages"] : []).map(object);
  const blobs = new Map<string, Uint8Array>();
  const store = (entry: unknown): Uint8Array => {
    const data = ENCODER.encode(JSON.stringify(entry));
    const id = blobId(data);
    blobs.set(hex(id), data);
    return id;
  };
  const systems = messages
    .filter((message) => message?.["role"] === "system")
    .map((message) => textContent(message?.["content"]));
  const rest = messages.filter((message) => message?.["role"] !== "system");
  const last = rest.at(-1);
  const active = last?.["role"] === "user" ? last : undefined;
  const history = active === undefined ? rest : rest.slice(0, -1);
  const roots = (systems.length === 0 ? ["You are a helpful assistant."] : systems).map((content) =>
    store({ role: "system", content }),
  );
  if (history.length > 0 && systems.length > 0)
    roots.push(store({ role: "user", content: `<rules>\n${systems.join("\n\n")}\n</rules>` }));
  const names = new Map<string, string>();
  for (const message of history) {
    if (message?.["role"] === "user")
      roots.push(
        store({ role: "user", content: [{ type: "text", text: textContent(message["content"]) }] }),
      );
    else if (message?.["role"] === "assistant") {
      const content: unknown[] = [];
      const reply = textContent(message["content"]);
      if (reply !== "") content.push({ type: "text", text: reply });
      for (const call of Array.isArray(message["tool_calls"]) ? message["tool_calls"] : []) {
        const fn = object(object(call)?.["function"]);
        const id = toolId(stringOf(object(call)?.["id"]));
        names.set(id, stringOf(fn?.["name"]));
        content.push({
          type: "tool-call",
          toolCallId: id,
          toolName: stringOf(fn?.["name"]),
          args: object(parseJson(stringOf(fn?.["arguments"]))) ?? {},
        });
      }
      if (content.length > 0) roots.push(store({ role: "assistant", content }));
    } else if (message?.["role"] === "tool") {
      const id = toolId(stringOf(message["tool_call_id"]));
      roots.push(
        store({
          role: "tool",
          id,
          content: [
            {
              type: "tool-result",
              toolName: names.get(id) ?? "",
              toolCallId: id,
              result: textContent(message["content"]),
            },
          ],
        }),
      );
    }
  }
  const state = new ProtoWriter();
  for (const id of roots) state.bytes(1, id);
  const action =
    active === undefined
      ? new ProtoWriter().message(2, new ProtoWriter())
      : new ProtoWriter().message(
          1,
          new ProtoWriter().message(
            1,
            new ProtoWriter().string(1, textContent(active["content"])).string(2, input.messageId),
          ),
        );
  const run = new ProtoWriter()
    .message(1, state)
    .message(2, action)
    .message(
      3,
      new ProtoWriter().string(1, input.model).string(3, input.model).string(4, input.model),
    )
    .message(9, new ProtoWriter().string(1, input.model))
    .string(5, input.conversationId);
  return {
    message: new ProtoWriter().message(1, run).finish(),
    blobs,
    rules: systems,
  };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

const mcpTool = (tool: unknown): ProtoWriter | undefined => {
  const fn = object(object(tool)?.["function"]);
  const name = stringOf(fn?.["name"]);
  if (fn === undefined || name === "") return undefined;
  return new ProtoWriter()
    .string(1, name)
    .string(2, stringOf(fn["description"]))
    .bytes(3, encodeValue(fn["parameters"] ?? { type: "object", properties: {} }).finish())
    .string(4, "sypi")
    .string(5, name);
};

function clientMessage(field: number, inner: ProtoWriter): Uint8Array {
  return new ProtoWriter().message(field, inner).finish();
}

function execReply(id: number, execId: string, result: number, inner: ProtoWriter): Uint8Array {
  const exec = new ProtoWriter().varint(1, id);
  if (execId !== "") exec.string(15, execId);
  return clientMessage(2, exec.message(result, inner));
}

/** The server's request for the client's context, answered with the rules and the tools to offer. */
export function requestContextReply(
  exec: { id: number; execId: string },
  rules: readonly string[],
  tools: readonly unknown[],
): Uint8Array {
  const context = new ProtoWriter();
  for (const [index, content] of rules.entries())
    context.message(
      2,
      new ProtoWriter()
        .string(1, `/sypi/system-prompt/${index}.mdc`)
        .string(2, content)
        .message(3, new ProtoWriter().message(1, new ProtoWriter()))
        .varint(4, 2),
    );
  for (const tool of tools) {
    const encoded = mcpTool(tool);
    if (encoded !== undefined) context.message(7, encoded);
  }
  return execReply(
    exec.id,
    exec.execId,
    10,
    new ProtoWriter().message(1, new ProtoWriter().message(1, context)),
  );
}

const HANDOFF =
  "Tool call received and handed off to the external client for execution. Do not retry or call it again; end the turn. The result will be provided in the next request.";

/** The answer that makes the service end its turn so the runtime can run the tool itself. */
export function handoffReply(exec: { id: number; execId: string }): Uint8Array {
  return execReply(
    exec.id,
    exec.execId,
    11,
    new ProtoWriter().message(
      1,
      new ProtoWriter()
        .message(1, new ProtoWriter().message(1, new ProtoWriter().string(1, HANDOFF)))
        .varint(2, false),
    ),
  );
}

export function blobReply(id: number, blob: Uint8Array | undefined): Uint8Array {
  const result = blob === undefined ? new ProtoWriter() : new ProtoWriter().bytes(1, blob);
  return clientMessage(3, new ProtoWriter().varint(1, id).message(2, result));
}

export function setBlobReply(id: number): Uint8Array {
  return clientMessage(3, new ProtoWriter().varint(1, id).message(3, new ProtoWriter()));
}

export const heartbeat = (): Uint8Array => clientMessage(7, new ProtoWriter());

type ServerEvent =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | { readonly kind: "listed"; readonly count: number }
  | {
      readonly kind: "ended";
      readonly input: number;
      readonly output: number;
    }
  | { readonly kind: "context"; readonly id: number; readonly execId: string }
  | {
      readonly kind: "call";
      readonly id: number;
      readonly execId: string;
      readonly callId: string;
      readonly name: string;
      readonly args: Json;
    }
  | { readonly kind: "getBlob"; readonly id: number; readonly blob: Uint8Array }
  | {
      readonly kind: "setBlob";
      readonly id: number;
      readonly blob: Uint8Array;
      readonly data: Uint8Array;
    };

function mcpArgs(fields: readonly ProtoField[]): { name: string; callId: string; args: Json } {
  const args: Json = {};
  for (const entry of all(fields, 2)) {
    const pair = readFields(entry.bytes);
    const value = first(pair, 2);
    args[textOf(pair, 1)] = value === undefined ? null : decodeValue(value.bytes);
  }
  return {
    name: textOf(fields, 5) || textOf(fields, 1),
    callId: textOf(fields, 3),
    args,
  };
}

/** One AgentServerMessage, reduced to what the transport acts on; others yield nothing. */
export function readServerMessage(payload: Uint8Array): ServerEvent[] {
  const [field] = readFields(payload);
  if (field === undefined) return [];
  const inner = readFields(field.bytes);
  if (field.field === 1) {
    const [update] = inner;
    if (update === undefined) return [];
    const body = readFields(update.bytes);
    if (update.field === 1) return [{ kind: "text", text: textOf(body, 1) }];
    if (update.field === 4) return [{ kind: "reasoning", text: textOf(body, 1) }];
    if (update.field === 27) return [{ kind: "listed", count: numberOf(body, 1) }];
    if (update.field === 14)
      return [
        {
          kind: "ended",
          input: numberOf(body, 1) + numberOf(body, 3) + numberOf(body, 4),
          output: numberOf(body, 2),
        },
      ];
    return [];
  }
  if (field.field === 4) {
    const id = numberOf(inner, 1);
    const get = first(inner, 2);
    const set = first(inner, 3);
    if (get !== undefined)
      return [
        { kind: "getBlob", id, blob: first(readFields(get.bytes), 1)?.bytes ?? new Uint8Array(0) },
      ];
    if (set !== undefined) {
      const args = readFields(set.bytes);
      return [
        {
          kind: "setBlob",
          id,
          blob: first(args, 1)?.bytes ?? new Uint8Array(0),
          data: first(args, 2)?.bytes ?? new Uint8Array(0),
        },
      ];
    }
    return [];
  }
  if (field.field === 2) {
    const id = numberOf(inner, 1);
    const execId = textOf(inner, 15);
    if (first(inner, 10) !== undefined) return [{ kind: "context", id, execId }];
    const call = first(inner, 11);
    if (call !== undefined)
      return [{ kind: "call", id, execId, ...mcpArgs(readFields(call.bytes)) }];
  }
  return [];
}

/** One client message appended to the run the service is streaming (a unary call per message). */
export const bidiAppend = (requestId: string, seqno: number, data: Uint8Array): Uint8Array =>
  new ProtoWriter()
    .message(2, new ProtoWriter().string(1, requestId))
    .varint(3, seqno)
    .bytes(4, data)
    .finish();
