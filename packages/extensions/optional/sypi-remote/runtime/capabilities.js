import { Type } from "typebox";
import {
  CAPABILITY_CONTRACT_ID,
  CAPABILITY_CONTRACT_VERSION,
  createCoreCapabilityModules,
} from "./capability-domain.js";
export { CAPABILITY_CONTRACT_ID, CAPABILITY_CONTRACT_VERSION, createCoreCapabilityModules };
const HttpMethodSchema = Type.Union([
  Type.Literal("GET"),
  Type.Literal("POST"),
  Type.Literal("PUT"),
  Type.Literal("DELETE"),
]);
const CapabilityKindSchema = Type.Union([Type.Literal("core"), Type.Literal("extension")]);
const CapabilityStatusSchema = Type.Union([
  Type.Literal("available"),
  Type.Literal("degraded"),
  Type.Literal("unavailable"),
]);
const CapabilityInputSchema = Type.Object(
  {
    type: Type.Union([
      Type.Literal("object"),
      Type.Literal("array"),
      Type.Literal("string"),
      Type.Literal("number"),
      Type.Literal("boolean"),
      Type.Literal("unknown"),
    ]),
    description: Type.Optional(Type.String()),
    properties: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
);
const CapabilityActionSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, pattern: "^[a-zA-Z0-9._:-]+$" }),
    method: HttpMethodSchema,
    path: Type.String({ minLength: 1 }),
    description: Type.String({ minLength: 1 }),
    available: Type.Boolean(),
    requiresTrust: Type.Optional(Type.Boolean()),
    input: Type.Optional(CapabilityInputSchema),
  },
  { additionalProperties: false },
);
const CapabilityViewSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, pattern: "^[a-zA-Z0-9._:-]+$" }),
    kind: Type.Union([
      Type.Literal("status"),
      Type.Literal("list"),
      Type.Literal("detail"),
      Type.Literal("command"),
      Type.Literal("approval"),
      Type.Literal("progress"),
      Type.Literal("artifact"),
      Type.Literal("form"),
      Type.Literal("stream"),
      Type.Literal("inspector"),
    ]),
    title: Type.String({ minLength: 1 }),
    description: Type.String({ minLength: 1 }),
    enabled: Type.Boolean(),
    available: Type.Boolean(),
  },
  { additionalProperties: false },
);
const CapabilityModuleSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, pattern: "^[a-zA-Z0-9._:-]+$" }),
    name: Type.String({ minLength: 1 }),
    label: Type.String({ minLength: 1 }),
    version: Type.String({ minLength: 1 }),
    kind: CapabilityKindSchema,
    status: CapabilityStatusSchema,
    enabled: Type.Boolean(),
    available: Type.Boolean(),
    description: Type.String({ minLength: 1 }),
    features: Type.Array(Type.String({ minLength: 1 })),
    actions: Type.Array(CapabilityActionSchema),
    views: Type.Array(CapabilityViewSchema),
    metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    reason: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);
const CapabilityManifestSchema = Type.Object(
  {
    contract: Type.Object(
      {
        id: Type.Literal(CAPABILITY_CONTRACT_ID),
        version: Type.Literal(CAPABILITY_CONTRACT_VERSION),
      },
      { additionalProperties: false },
    ),
    protocolVersion: Type.String({ minLength: 1 }),
    modules: Type.Array(CapabilityModuleSchema),
  },
  { additionalProperties: false },
);
const CapabilityInvocationSchema = Type.Object(
  {
    module: Type.String({ minLength: 1, pattern: "^[a-zA-Z0-9._:-]+$" }),
    action: Type.String({ minLength: 1, pattern: "^[a-zA-Z0-9._:-]+$" }),
    input: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
);
export {
  CapabilityActionSchema,
  CapabilityInvocationSchema,
  CapabilityManifestSchema,
  CapabilityModuleSchema,
  CapabilityViewSchema,
};
export class CapabilityError extends Error {
  code;
  module;
  action;
  constructor(code, moduleId, actionId, message) {
    super(message);
    this.name = "CapabilityError";
    this.code = code;
    this.module = moduleId;
    this.action = actionId;
  }
}
/** Registry used by the authenticated remote surface and generic clients. */
export class CapabilityRegistry {
  #adapters = new Map();
  register(adapter) {
    if (this.#adapters.has(adapter.module.id)) {
      throw new Error(`capability module is already registered: ${adapter.module.id}`);
    }
    this.#adapters.set(adapter.module.id, adapter);
  }
  clear() {
    this.#adapters.clear();
  }
  manifest(protocolVersion) {
    return {
      contract: { id: CAPABILITY_CONTRACT_ID, version: CAPABILITY_CONTRACT_VERSION },
      protocolVersion,
      modules: [...this.#adapters.values()]
        .map((adapter) => adapter.module)
        .toSorted((left, right) => left.id.localeCompare(right.id)),
    };
  }
  module(id) {
    return this.#adapters.get(id)?.module;
  }
  async invoke(moduleId, actionId, input) {
    const adapter = this.#adapters.get(moduleId);
    if (adapter === undefined) {
      throw new CapabilityError(
        "unknown-module",
        moduleId,
        actionId,
        `unknown capability module: ${moduleId}`,
      );
    }
    const descriptor = adapter.module.actions.find((candidate) => candidate.id === actionId);
    if (descriptor === undefined) {
      throw new CapabilityError(
        "unknown-action",
        moduleId,
        actionId,
        `unknown capability action: ${moduleId}.${actionId}`,
      );
    }
    if (!descriptor.available || adapter.module.status === "unavailable") {
      throw new CapabilityError(
        "unavailable",
        moduleId,
        actionId,
        `capability action is unavailable: ${moduleId}.${actionId}`,
      );
    }
    return adapter.invoke(input);
  }
}
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function stringValue(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}
function sourceOf(value) {
  const row = record(value);
  const sourceInfo = row?.["sourceInfo"];
  const source = record(sourceInfo)?.["source"];
  return stringValue(source);
}
function commandSourceKind(value) {
  const source = record(value)?.["source"];
  return source === "extension" || source === "prompt" || source === "skill" ? source : undefined;
}
function readCommands(source) {
  let values = [];
  try {
    values = source.getCommands?.() ?? [];
  } catch {
    return [];
  }
  return values.flatMap((value) => {
    const row = record(value);
    const name = stringValue(row?.["name"]);
    if (name === undefined) return [];
    const description = stringValue(row?.["description"]);
    const origin = sourceOf(value);
    const sourceKind = commandSourceKind(value);
    return [
      {
        name,
        ...(description === undefined ? {} : { description }),
        ...(origin === undefined ? {} : { source: origin }),
        ...(sourceKind === undefined ? {} : { sourceKind }),
      },
    ];
  });
}
function readTools(source) {
  let values = [];
  try {
    values = source.getAllTools?.() ?? [];
  } catch {
    return [];
  }
  return values.flatMap((value) => {
    const row = record(value);
    const name = stringValue(row?.["name"]);
    const description = stringValue(row?.["description"]);
    if (name === undefined || description === undefined) return [];
    const origin = sourceOf(value);
    return [{ name, description, ...(origin === undefined ? {} : { source: origin }) }];
  });
}
export function inspectExtensions(source) {
  const commands = readCommands(source);
  const tools = readTools(source);
  const sources = [
    ...commands.flatMap((command) => (command.source === undefined ? [] : [command.source])),
    ...tools.flatMap((tool) => (tool.source === undefined ? [] : [tool.source])),
  ]
    .filter((value, index, values) => values.indexOf(value) === index)
    .toSorted();
  return { commands, tools, sources };
}
export const emptyMultiAgentAdapter = {
  snapshots: () => [],
  provider: () => undefined,
  subscribe: () => () => {},
  registerResponder: () => () => {},
};
