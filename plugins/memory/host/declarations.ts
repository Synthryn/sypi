import type { ContributionDescriptor, ToolSchema } from "@synthryn/sypi/sdk/contributions";
import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_INPUT_SCHEMA,
  ADDRESS_OUTPUT_SCHEMA,
} from "@synthryn/sypi/sdk/addresses";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";

/** Observer phases that read the store into the process's copy before the first request needs it. */
const PRIMING_PHASES = [
  "plugin.activated",
  "session.opened",
  "session.attached",
  "run.admitted",
  "message.admitted",
] as const;
/** The observer phase that shows the chip: a model request is on its way. */
export const CHIP_PHASE = "model.requested" as const;

/** Observer phases that feed auto-retain: the turn's text, then the turn finishing. */
export const AUTO_PHASES = ["message.committed", "run.settled"] as const;
const object = (
  properties: Readonly<Record<string, ToolSchema>>,
  required: string[],
): ToolSchema => ({ type: "object", properties, required, additionalProperties: false });
const id = { type: "string" as const, minLength: 1, maxLength: 256 };
const outputSchema = object({ result: { type: "string" } }, ["result"]);
const query = { type: "string" as const, minLength: 1, maxLength: 1024 };
/** Memory tools that only look things up. */
const READ_ONLY: ReadonlySet<string> = new Set(["read", "search", "recall"]);
/** Later sessions act on what these store, so each call is asked. */
const EVERY_CALL: ReadonlySet<string> = new Set(["write", "edit", "delete"]);
const addressTool = {
  kind: "tool" as const,
  contributionId: ADDRESS_CONTRIBUTION_ID,
  description: "Read saved memories: @memory lists them, @memory/<note> reads one",
  handler: { id: ADDRESS_CONTRIBUTION_ID, inputContract: "json-v1", outputContract: "json-v1" },
  inputSchemaRevision: "json-v1",
  outputSchemaRevision: "json-v1",
  inputSchema: ADDRESS_INPUT_SCHEMA,
  outputSchema: ADDRESS_OUTPUT_SCHEMA,
  consent: {
    family: "plugin" as const,
    capability: "tool.invoke" as const,
    readOnly: true as const,
  },
};
const memoryTools = [
  {
    name: "write",
    description:
      "Store or replace profile memory with source provenance. Save durable facts (decisions, preferences, project conventions), not task progress or secrets. Memories stay with this project unless global is true",
    revision: 2,
    inputSchema: object(
      {
        id,
        text: { type: "string", maxLength: 8192 },
        source: { type: "string", maxLength: 1024 },
        global: { type: "boolean" },
      },
      ["id", "text", "source"],
    ),
  },
  {
    name: "read",
    description: "Read one memory in this profile",
    inputSchema: object({ id }, ["id"]),
  },
  {
    name: "search",
    description: "Retrieve memories containing the exact query in text or source label",
    inputSchema: object({ query, limit: { type: "integer", minimum: 1, maximum: 32 } }, [
      "query",
      "limit",
    ]),
  },
  {
    name: "recall",
    description:
      "Rank this profile's memories against a natural-language query (word relevance, recency and pins) and return the best matches with scores and provenance. Use it before answering about past sessions or the user's preferences",
    inputSchema: object({ query, limit: { type: "integer", minimum: 1, maximum: 32 } }, ["query"]),
  },
  {
    name: "pin",
    description: "Pin a memory so recall ranks it higher, or unpin it",
    inputSchema: object({ id, pinned: { type: "boolean" } }, ["id", "pinned"]),
  },
  {
    name: "edit",
    description:
      "Edit a memory by id (from recall or read). update replaces the whole text, so read the full memory first; forget deletes it; invalidate retires an outdated one, optionally naming its replacement. Memories of other projects are refused",
    inputSchema: object(
      {
        id,
        op: { type: "string", enum: ["update", "forget", "invalidate"] },
        text: { type: "string", maxLength: 8192 },
        replacedBy: id,
      },
      ["id", "op"],
    ),
  },
  {
    name: "reflect",
    description:
      "Ask the reflection model to consolidate related memories into one proposed summary. Nothing is saved until the user approves it with /memory-reflect-apply",
    inputSchema: object({ topic: { type: "string", maxLength: 1024 } }, []),
  },
  {
    name: "delete",
    description: "Delete one memory in this profile",
    inputSchema: object({ id }, ["id"]),
  },
].map(({ name, description, inputSchema, revision = 1 }) => ({
  kind: "tool" as const,
  contributionId: `memory.${name}`,
  description,
  handler: {
    id: `memory.${name}`,
    inputContract: `memory.${name}.input.v${revision}`,
    outputContract: "memory.result.v1",
  },
  inputSchemaRevision: `memory.${name}.input.v${revision}`,
  outputSchemaRevision: "memory.result.v1",
  inputSchema,
  outputSchema,
  consent: {
    family: "plugin" as const,
    capability: "tool.invoke" as const,
    // Lookups change nothing, so plan mode lets them run.
    ...(READ_ONLY.has(name) ? { readOnly: true as const } : {}),
    ...(EVERY_CALL.has(name) ? { everyCall: true as const } : {}),
  },
}));
export const tools = [...memoryTools, addressTool];
const commandDescriptions: Readonly<Record<string, string>> = {
  list: "List profile memories and provenance",
  delete: "Delete a profile memory by id",
  update: "Replace the text of a profile memory ({ id, text }); provenance stays",
  reflect: "Ask the reflection model to propose one summary of related memories (optional topic)",
  "reflect-apply": "Save the proposed memory summary with this id ({ text: id })",
  "reflect-discard": "Discard the proposed memory summary",
  review: "List memories mined automatically that wait for your review",
  accept:
    "Save one mined memory /memory-review listed, by id; all brings up the list to save them there ({ text: id|all })",
  reject: "Turn down a waiting mined memory by id, or all of them ({ text: id|all })",
};
const commands = Object.entries(commandDescriptions).map(([name, description], position) => ({
  kind: "command" as const,
  contributionId: `memory-${name}`,
  name: `memory-${name}`,
  description,
  handler: { id: `memory-${name}`, inputContract: "json-v1", outputContract: "json-v1" },
  placement: { surface: "command-palette" as const, position },
}));
const hook = (
  contributionId: string,
  phase: PluginTransformInput["phase"],
): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId,
  phase,
  handler: { id: contributionId, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});
/** Hook handler ids: the first sees the user's message, the second adds the recalled memories. */
export const HOOKS = ["memory-recall-message", "memory-recall-request"];
const OBSERVER = {
  id: "memory-observer",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
const ACTION = {
  id: "memory-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const declarations: readonly ContributionDescriptor[] = [
  ...tools,
  ...commands,
  hook(HOOKS[0] as string, "message.before_request"),
  hook(HOOKS[1] as string, "model.before_request"),
  ...[...PRIMING_PHASES, CHIP_PHASE, ...AUTO_PHASES].map((phase) => ({
    kind: "observer" as const,
    contributionId: `memory-${phase}`,
    phase,
    handler: OBSERVER,
    // Only the committed text of messages is asked for, for auto-retain.
    ...(phase === "message.committed" ? { includeText: true as const } : {}),
  })),
  {
    kind: "view",
    contributionId: "memory-view",
    viewId: "memory",
    placement: { surface: "session-panel", position: 0 },
    actionHandler: ACTION,
    requiredInteractions: ["group", "text"],
    fallback: {
      kind: "text",
      text: "Use /memory-list to list memories and /memory-delete to delete by id.",
    },
    root: {
      kind: "group",
      nodeId: "memory",
      label: "Profile memories",
      children: [
        {
          kind: "text",
          nodeId: "status",
          text: "Use /memory-list to load this profile's memories.",
        },
      ],
    },
  },
];
