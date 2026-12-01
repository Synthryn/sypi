import { isRecord } from "../../../protocol/src/value-guards.ts";

/** The request id a turn of a provider's own agent runs under; it has no model request cut of its own. */
export const AGENT_REQUEST_ID = "__sypi_agent_turn__";

/** The provider id an agent's replies are saved under; SyPi can read them as plain text. */
export const ACP_PROVIDER_ID = "acp-agent";

export type AcpStopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

const STOP_REASONS: readonly string[] = [
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
];

export function stopReasonOf(value: unknown): AcpStopReason | undefined {
  const reason = isRecord(value) ? value["stopReason"] : undefined;
  return typeof reason === "string" && STOP_REASONS.includes(reason)
    ? (reason as AcpStopReason)
    : undefined;
}

export type AcpContent =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "diff";
      readonly path: string;
      readonly oldText: string | null;
      readonly newText: string;
    }
  | { readonly type: "terminal"; readonly terminalId: string };

export interface AcpLocation {
  readonly path: string;
  readonly line?: number;
}

/** What the agent says about one tool call it runs (or asks to run); every field is optional after the first frame. */
export interface AcpToolFrame {
  readonly toolCallId: string;
  readonly title?: string;
  readonly kind?: string;
  readonly status?: string;
  readonly content: readonly AcpContent[];
  readonly locations: readonly AcpLocation[];
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
}

export interface AcpPermissionOption {
  readonly optionId: string;
  readonly kind: string;
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

function contentOf(value: unknown): AcpContent[] {
  if (!Array.isArray(value)) return [];
  const out: AcpContent[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (
      item["type"] === "diff" &&
      typeof item["path"] === "string" &&
      typeof item["newText"] === "string"
    )
      out.push({
        type: "diff",
        path: item["path"],
        oldText: typeof item["oldText"] === "string" ? item["oldText"] : null,
        newText: item["newText"],
      });
    else if (item["type"] === "terminal" && typeof item["terminalId"] === "string")
      out.push({ type: "terminal", terminalId: item["terminalId"] });
    else if (item["type"] === "content" && isRecord(item["content"])) {
      const body = text(item["content"]["text"]);
      if (item["content"]["type"] === "text" && body !== undefined)
        out.push({ type: "text", text: body });
    }
  }
  return out;
}

export function toolFrameOf(value: unknown): AcpToolFrame | undefined {
  if (!isRecord(value) || typeof value["toolCallId"] !== "string") return undefined;
  const locations: AcpLocation[] = [];
  if (Array.isArray(value["locations"]))
    for (const place of value["locations"])
      if (isRecord(place) && typeof place["path"] === "string")
        locations.push({
          path: place["path"],
          ...(typeof place["line"] === "number" ? { line: place["line"] } : {}),
        });
  const title = text(value["title"]);
  const kind = text(value["kind"]);
  const status = text(value["status"]);
  return {
    toolCallId: value["toolCallId"],
    ...(title === undefined ? {} : { title }),
    ...(kind === undefined ? {} : { kind }),
    ...(status === undefined ? {} : { status }),
    content: contentOf(value["content"]),
    locations,
    ...(value["rawInput"] === undefined ? {} : { rawInput: value["rawInput"] }),
    ...(value["rawOutput"] === undefined ? {} : { rawOutput: value["rawOutput"] }),
  };
}

export function permissionOptionsOf(value: unknown): AcpPermissionOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((option): AcpPermissionOption[] =>
    isRecord(option) && typeof option["optionId"] === "string" && typeof option["kind"] === "string"
      ? [{ optionId: option["optionId"], kind: option["kind"] }]
      : [],
  );
}

/** The text of a streamed message chunk, when it is a text block. */
export function chunkText(update: Record<string, unknown>): string | undefined {
  const content = update["content"];
  return isRecord(content) && content["type"] === "text" ? text(content["text"]) : undefined;
}
