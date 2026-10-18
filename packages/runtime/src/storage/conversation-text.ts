export const conversationTextLimits = Object.freeze({
  partsPerPage: 8,
  textBytesPerPart: 4096,
  cursorCharacters: 16384,
});

export interface ConversationTextPart {
  readonly sequence: string;
  readonly kind: "user-message" | "assistant-message";
  readonly offset: number;
  readonly text: string;
  readonly final: boolean;
}

export interface ConversationTextPage {
  readonly messages: readonly ConversationTextPart[];
  readonly cursor: string;
  readonly nextCursor: string | undefined;
}

export function parseConversationTextParts(
  value: unknown,
): readonly ConversationTextPart[] | undefined {
  if (!Array.isArray(value) || value.length > conversationTextLimits.partsPerPage) return undefined;
  const parts: ConversationTextPart[] = [];
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const candidate of value) {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
      return undefined;
    const part = candidate as Record<string, unknown>;
    const keys = ["sequence", "kind", "offset", "text", "final"];
    if (
      Object.keys(part).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(part, key)) ||
      typeof part["sequence"] !== "string" ||
      !/^[1-9][0-9]{0,127}$/u.test(part["sequence"]) ||
      (part["kind"] !== "user-message" && part["kind"] !== "assistant-message") ||
      typeof part["offset"] !== "number" ||
      !Number.isSafeInteger(part["offset"]) ||
      part["offset"] < 0 ||
      part["offset"] > 1_048_576 ||
      typeof part["text"] !== "string" ||
      typeof part["final"] !== "boolean"
    )
      return undefined;
    const bytes = encoder.encode(part["text"]);
    if (
      bytes.length > conversationTextLimits.textBytesPerPart ||
      part["offset"] + bytes.length > 1_048_576 ||
      decoder.decode(bytes) !== part["text"] ||
      (bytes.length === 0 && (!part["final"] || part["offset"] !== 0))
    )
      return undefined;
    const previous = parts.at(-1);
    if (previous) {
      if (!previous.final) {
        if (
          part["sequence"] !== previous.sequence ||
          part["kind"] !== previous.kind ||
          part["offset"] !== previous.offset + encoder.encode(previous.text).length
        )
          return undefined;
      } else if (BigInt(part["sequence"]) <= BigInt(previous.sequence) || part["offset"] !== 0)
        return undefined;
    }
    parts.push(
      Object.freeze({
        sequence: part["sequence"],
        kind: part["kind"],
        offset: part["offset"],
        text: part["text"],
        final: part["final"],
      }),
    );
  }
  return Object.freeze(parts);
}
