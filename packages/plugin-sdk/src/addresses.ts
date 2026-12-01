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
