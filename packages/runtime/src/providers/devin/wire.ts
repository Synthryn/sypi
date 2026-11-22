import { createHash } from "node:crypto";
import { ProtoWriter, all, first, numberOf, readFields, textOf } from "../_shared/protobuf.ts";
import type { ChatEvent } from "../_shared/chat-sse.ts";

/** Field numbers of the Cascade chat service, named next to what they carry. */
const SOURCE = { user: 1, assistant: 2, tool: 4 } as const;
const CASCADE_REQUEST = 5;
const PLANNER_DEFAULT = 1;
const CACHE_EPHEMERAL = 1;
const STOP_MAX_TOKENS = 3;
const TOOL_ID_MAX = 40;

export interface DevinIdentity {
  readonly ideName: string;
  readonly ideType: string;
  readonly ideVersion: string;
  readonly extensionName: string;
  readonly extensionVersion: string;
  readonly locale: string;
  readonly os: string;
}

/** The released CLI's identity; the service gates router assignment and models on it. */
export const CLI_IDENTITY: DevinIdentity = {
  ideName: "devin-cli",
  ideType: "chisel",
  ideVersion: "3000.12.57",
  extensionName: "chisel",
  extensionVersion: "3000.12.57",
  locale: "en",
  os: process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : "linux",
};

const SESSION_PREFIX = "devin-session-token$";

/** Bare JWT-shaped session tokens get the prefix; every other key goes out as stored. */
export function devinCredential(token: string): string {
  const key = token.trim();
  if (key.startsWith(SESSION_PREFIX)) return key;
  return key.split(".").length === 3 ? `${SESSION_PREFIX}${key}` : key;
}

function metadata(token: string, userJwt: string): ProtoWriter {
  const identity = CLI_IDENTITY;
  return new ProtoWriter()
    .string(1, identity.ideName)
    .string(2, identity.extensionVersion)
    .string(3, devinCredential(token))
    .string(4, identity.locale)
    .string(5, identity.os)
    .string(7, identity.ideVersion)
    .string(12, identity.extensionName)
    .string(21, userJwt)
    .string(28, identity.ideType);
}

export function userJwtRequest(token: string): Uint8Array {
  return new ProtoWriter().message(1, metadata(token, "")).finish();
}

/** `{ userJwt, customApiServerUrl }` of a GetUserJwt answer, or undefined when it carries no JWT. */
export function parseUserJwt(payload: Uint8Array): { jwt: string; server: string } | undefined {
  const fields = readFields(payload);
  const jwt = textOf(fields, 1);
  return jwt === "" ? undefined : { jwt, server: textOf(fields, 2).trim() };
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;
const stringOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** Ids replayed to a model host that caps them: kept inside the allowed alphabet and length. */
export const toolId = (id: string): string => id.replace(/[^\w-]/gu, "_").slice(0, TOOL_ID_MAX);

function uuidFrom(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function prompt(id: string, source: number, text: string): ProtoWriter {
  return new ProtoWriter().string(1, id).varint(2, source).string(3, text);
}

function toolCall(call: Json): ProtoWriter | undefined {
  const fn = object(call["function"]);
  const name = stringOf(fn?.["name"]);
  if (fn === undefined || name === "") return undefined;
  return new ProtoWriter()
    .string(1, toolId(stringOf(call["id"])))
    .string(2, name)
    .string(3, stringOf(fn["arguments"]) || "{}");
}

function messagePrompts(messages: readonly unknown[], cascadeId: string): ProtoWriter[] {
  const prompts: ProtoWriter[] = [];
  for (const [index, entry] of messages.entries()) {
    const message = object(entry);
    const role = stringOf(message?.["role"]);
    const content = stringOf(message?.["content"]);
    const id = uuidFrom(`${cascadeId}\0${index}\0${role}`);
    if (role === "user") prompts.push(prompt(id, SOURCE.user, content));
    else if (role === "tool")
      prompts.push(
        prompt(id, SOURCE.tool, content).string(7, toolId(stringOf(message?.["tool_call_id"]))),
      );
    else if (role === "assistant") {
      const writer = prompt(id, SOURCE.assistant, content);
      const calls = Array.isArray(message?.["tool_calls"]) ? message["tool_calls"] : [];
      for (const call of calls) {
        const encoded = toolCall(object(call) ?? {});
        if (encoded !== undefined) writer.message(6, encoded);
      }
      const thinking = stringOf(message?.["reasoning_content"]);
      if (thinking !== "") writer.string(11, thinking);
      prompts.push(writer);
    }
  }
  return prompts;
}

export interface DevinChatRequest {
  readonly token: string;
  readonly userJwt: string;
  readonly cascadeId: string;
  readonly executionId: string;
}

/** A GetChatMessage request built from one Chat Completions request body. */
export function chatMessageRequest(body: Json, auth: DevinChatRequest): Uint8Array {
  const messages = Array.isArray(body["messages"]) ? body["messages"] : [];
  const system = messages
    .map(object)
    .filter((message) => message?.["role"] === "system")
    .map((message) => stringOf(message?.["content"]))
    .join("\n\n");
  const writer = new ProtoWriter().message(1, metadata(auth.token, auth.userJwt)).string(2, system);
  for (const entry of messagePrompts(messages, auth.cascadeId)) writer.message(3, entry);
  writer.varint(7, CASCADE_REQUEST);
  const limit = body["max_completion_tokens"] ?? body["max_tokens"];
  const temperature = typeof body["temperature"] === "number" ? body["temperature"] : 1;
  writer.message(
    8,
    new ProtoWriter()
      .varint(1, 1)
      .varint(2, typeof limit === "number" && limit > 0 ? limit : 64_000)
      .varint(3, 400)
      // The service answers a temperature of exactly zero with an opaque invalid_argument.
      .double(5, Math.max(temperature, 0.01))
      .varint(7, 40)
      .double(8, Math.fround(0.95)),
  );
  for (const tool of Array.isArray(body["tools"]) ? body["tools"] : []) {
    const fn = object(object(tool)?.["function"]);
    if (fn === undefined) continue;
    writer.message(
      10,
      new ProtoWriter()
        .string(1, stringOf(fn["name"]))
        .string(2, stringOf(fn["description"]))
        .string(3, JSON.stringify(fn["parameters"] ?? { type: "object" })),
    );
  }
  writer
    .message(12, new ProtoWriter().string(1, "auto"))
    .message(13, new ProtoWriter().varint(1, CACHE_EPHEMERAL))
    .string(16, auth.cascadeId)
    .varint(20, PLANNER_DEFAULT)
    .string(21, stringOf(body["model"]))
    .string(22, auth.executionId);
  return writer.finish();
}

/** Turns one GetChatMessageResponse frame into runtime-facing events; `state` tracks open calls. */
export interface DevinStreamState {
  readonly order: Map<string, number>;
  readonly args: Map<string, string>;
  active: string | undefined;
}

export const newStreamState = (): DevinStreamState => ({
  order: new Map(),
  args: new Map(),
  active: undefined,
});

export function chatEventsOf(payload: Uint8Array, state: DevinStreamState): ChatEvent[] {
  const fields = readFields(payload);
  const events: ChatEvent[] = [];
  const thinking = textOf(fields, 9);
  if (thinking !== "") events.push({ type: "reasoning", text: thinking });
  const text = textOf(fields, 3);
  if (text !== "") events.push({ type: "text", text });
  for (const entry of all(fields, 6)) {
    const call = readFields(entry.bytes);
    const id = textOf(call, 1) || state.active;
    if (id === undefined) continue;
    const name = textOf(call, 2);
    const delta = textOf(call, 3);
    let index = state.order.get(id);
    if (index === undefined) {
      index = state.order.size;
      state.order.set(id, index);
      state.args.set(id, "");
      events.push({ type: "tool", index, id: toolId(id), name, arguments: "" });
    }
    state.active = id;
    if (delta === "") continue;
    // A host may resend the whole argument text instead of the new part.
    const previous = state.args.get(id) ?? "";
    const accumulated = delta.startsWith(previous) ? delta : previous + delta;
    state.args.set(id, accumulated);
    events.push({ type: "tool", index, arguments: accumulated.slice(previous.length) });
  }
  const usage = first(fields, 7);
  if (usage !== undefined) {
    const stats = readFields(usage.bytes);
    events.push({
      type: "usage",
      input: numberOf(stats, 2) + numberOf(stats, 4) + numberOf(stats, 5),
      output: numberOf(stats, 3),
    });
  }
  if (numberOf(fields, 5) === STOP_MAX_TOKENS) events.push({ type: "length" });
  return events;
}
