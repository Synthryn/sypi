import type { ToolSchema } from "../../protocol/src/plugin-customization-contract.ts";

/**
 * A package offers the meta address kind `@<its id>/...` by declaring a read-only tool whose
 * contribution id is this one. The runtime calls it, through the package's normal consent, when a
 * model or the user reads `@<id>/path?query:from-to`.
 */
export const ADDRESS_CONTRIBUTION_ID = "address";

/** The longest summary the runtime takes from the `address` tool's description for the model's instructions. */
export const ADDRESS_SUMMARY_MAX_LENGTH = 100;

/** What the runtime sends: the path after the kind (`page/abc`) and the raw query text (`a=1&b=2`, or empty). */
export interface AddressRequest {
  readonly path: string;
  readonly query: string;
}

/** What the package answers: the text of the thing the address names. */
export interface AddressReply {
  readonly text: string;
}

/** The `inputSchema` the tool declares; the runtime sends exactly these two fields. */
export const ADDRESS_INPUT_SCHEMA: ToolSchema = {
  type: "object",
  properties: {
    path: { type: "string", maxLength: 1024 },
    query: { type: "string", maxLength: 1024 },
  },
  required: ["path", "query"],
  additionalProperties: false,
};

/** The `outputSchema` the tool declares. */
export const ADDRESS_OUTPUT_SCHEMA: ToolSchema = {
  type: "object",
  properties: { text: { type: "string", maxLength: 262_144 } },
  required: ["text"],
  additionalProperties: false,
};

/** The request of an `address` tool call, or a thrown error for any other input. */
export function addressRequest(input: unknown): AddressRequest {
  if (
    typeof input === "object" &&
    input !== null &&
    "path" in input &&
    "query" in input &&
    typeof input.path === "string" &&
    typeof input.query === "string"
  )
    return { path: input.path, query: input.query };
  throw new TypeError("An address call carries a path and a query, both text");
}

/**
 * A package that also lets `write` and `edit` reach its kind declares a second tool with this
 * contribution id and a consent that is not `readOnly` (the field is left out). Without it the kind stays read-only. The runtime
 * calls it only when the run allows model writes, and the package may still refuse.
 */
export const ADDRESS_WRITE_CONTRIBUTION_ID = "address-write";

/** What the runtime sends to a write: the address path and query, and the whole new text. */
export interface AddressWriteRequest extends AddressRequest {
  readonly content: string;
}

/** The most text one address write carries, as characters (the runtime caps bytes at 1 MiB). */
export const ADDRESS_WRITE_MAX_LENGTH = 1_048_576;

/** The `inputSchema` of the `address-write` tool; the reply is `{ text }`, the receipt the model sees. */
export const ADDRESS_WRITE_INPUT_SCHEMA: ToolSchema = {
  type: "object",
  properties: {
    path: { type: "string", maxLength: 1024 },
    query: { type: "string", maxLength: 1024 },
    content: { type: "string", maxLength: ADDRESS_WRITE_MAX_LENGTH },
  },
  required: ["path", "query", "content"],
  additionalProperties: false,
};

/** The request of an `address-write` tool call, or a thrown error for any other input. */
export function addressWriteRequest(input: unknown): AddressWriteRequest {
  const request = addressRequest(input);
  if (
    typeof input === "object" &&
    input !== null &&
    "content" in input &&
    typeof input.content === "string"
  )
    return { ...request, content: input.content };
  throw new TypeError("An address write carries a path, a query and content, all text");
}

/**
 * A package that can name what lives under its kind declares a third read-only tool with this
 * contribution id and the `address` tool's input schema. The runtime calls it with an empty path
 * and query and uses the answer for completion after `@<id>/` and for searching the container.
 */
export const ADDRESS_LIST_CONTRIBUTION_ID = "address-list";

/** The most entries one list answers; the runtime reads at most 200 of them for a container search. */
export const ADDRESS_LIST_MAX_ENTRIES = 500;

/** One thing under the kind: `path` is what follows `@<id>/` and reads with the `address` tool; `detail` is a short note. */
export interface AddressListEntry {
  readonly path: string;
  readonly detail: string;
}

/** The `outputSchema` of the `address-list` tool. */
export const ADDRESS_LIST_OUTPUT_SCHEMA: ToolSchema = {
  type: "object",
  properties: {
    entries: {
      type: "array",
      maxItems: ADDRESS_LIST_MAX_ENTRIES,
      items: {
        type: "object",
        properties: {
          path: { type: "string", maxLength: 512 },
          detail: { type: "string", maxLength: 200 },
        },
        required: ["path", "detail"],
        additionalProperties: false,
      },
    },
  },
  required: ["entries"],
  additionalProperties: false,
};
