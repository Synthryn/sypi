import { Type, type Static } from "typebox";

export const CAPABILITY_CONTRACT_ID = "sypi.remote.capabilities" as const;
export const CAPABILITY_CONTRACT_VERSION = "1.0" as const;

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

export type CapabilityHttpMethod = Static<typeof HttpMethodSchema>;
export type CapabilityKind = Static<typeof CapabilityKindSchema>;
export type CapabilityStatus = Static<typeof CapabilityStatusSchema>;
export type CapabilityInput = Static<typeof CapabilityInputSchema>;
export type CapabilityAction = Static<typeof CapabilityActionSchema>;
export type CapabilityView = Static<typeof CapabilityViewSchema>;
export type CapabilityModule = Static<typeof CapabilityModuleSchema>;
export type CapabilityManifest = Static<typeof CapabilityManifestSchema>;
export type CapabilityInvocationRequest = Static<typeof CapabilityInvocationSchema>;

export {
  CapabilityActionSchema,
  CapabilityInvocationSchema,
  CapabilityManifestSchema,
  CapabilityModuleSchema,
  CapabilityViewSchema,
};

export type CapabilityValue =
  | null
  | boolean
  | number
  | string
  | CapabilityValue[]
  | { readonly [key: string]: CapabilityValue };

export interface CapabilityActionHandler {
  (input: unknown): unknown;
}

export interface CapabilityAdapter {
  readonly module: CapabilityModule;
  readonly invoke: CapabilityActionHandler;
}

export class CapabilityError extends Error {
  readonly code: "unknown-module" | "unknown-action" | "unavailable";
  readonly module: string;
  readonly action: string;

  constructor(
    code: "unknown-module" | "unknown-action" | "unavailable",
    moduleId: string,
    actionId: string,
    message: string,
  ) {
    super(message);
    this.name = "CapabilityError";
    this.code = code;
    this.module = moduleId;
    this.action = actionId;
  }
}

/** Registry used by the authenticated remote surface and generic clients. */
export class CapabilityRegistry {
  readonly #adapters = new Map<string, CapabilityAdapter>();

  register(adapter: CapabilityAdapter): void {
    if (this.#adapters.has(adapter.module.id)) {
      throw new Error(`capability module is already registered: ${adapter.module.id}`);
    }
    this.#adapters.set(adapter.module.id, adapter);
  }

  clear(): void {
    this.#adapters.clear();
  }

  manifest(protocolVersion: string): CapabilityManifest {
    return {
      contract: { id: CAPABILITY_CONTRACT_ID, version: CAPABILITY_CONTRACT_VERSION },
      protocolVersion,
      modules: [...this.#adapters.values()]
        .map((adapter) => adapter.module)
        .toSorted((left, right) => left.id.localeCompare(right.id)),
    };
  }

  module(id: string): CapabilityModule | undefined {
    return this.#adapters.get(id)?.module;
  }

  async invoke(moduleId: string, actionId: string, input: unknown): Promise<unknown> {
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

export interface ExtensionCapabilityCommand {
  readonly name: string;
  readonly description?: string;
  readonly source?: string;
}

export interface ExtensionCapabilityTool {
  readonly name: string;
  readonly description: string;
  readonly source?: string;
}

export interface ExtensionCapabilityMetadata {
  readonly commands: readonly ExtensionCapabilityCommand[];
  readonly tools: readonly ExtensionCapabilityTool[];
  readonly sources: readonly string[];
}

export interface ExtensionCapabilitySource {
  readonly getCommands?: () => readonly unknown[];
  readonly getAllTools?: () => readonly unknown[];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function sourceOf(value: unknown): string | undefined {
  const row = record(value);
  const sourceInfo = row?.["sourceInfo"];
  const source = record(sourceInfo)?.["source"];
  return stringValue(source);
}

function readCommands(source: ExtensionCapabilitySource): ExtensionCapabilityCommand[] {
  let values: readonly unknown[] = [];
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
    return [
      {
        name,
        ...(description === undefined ? {} : { description }),
        ...(origin === undefined ? {} : { source: origin }),
      },
    ];
  });
}

function readTools(source: ExtensionCapabilitySource): ExtensionCapabilityTool[] {
  let values: readonly unknown[] = [];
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

export function inspectExtensions(source: ExtensionCapabilitySource): ExtensionCapabilityMetadata {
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

export interface CoreCapabilityAvailability {
  readonly multiAgent: boolean;
  readonly terminal: boolean;
  readonly notifications: boolean;
  readonly projectTrusted: boolean;
  readonly extensions?: ExtensionCapabilityMetadata;
}

function action(
  id: string,
  method: CapabilityHttpMethod,
  path: string,
  description: string,
  available: boolean,
  options: { readonly requiresTrust?: boolean; readonly input?: CapabilityInput } = {},
): CapabilityAction {
  return {
    id,
    method,
    path,
    description,
    available,
    ...(options.requiresTrust === undefined ? {} : { requiresTrust: options.requiresTrust }),
    ...(options.input === undefined ? {} : { input: options.input }),
  };
}

function module(
  id: string,
  name: string,
  description: string,
  kind: CapabilityKind,
  actions: readonly CapabilityAction[],
  features: readonly string[],
  options: {
    readonly status?: CapabilityStatus;
    readonly enabled?: boolean;
    readonly metadata?: Record<string, unknown>;
    readonly reason?: string;
  } = {},
): CapabilityModule {
  const status =
    options.status ??
    (actions.some((candidate) => candidate.available) ? "available" : "unavailable");
  const available = actions.some((candidate) => candidate.available);
  const enabled = options.enabled ?? status !== "unavailable";
  return {
    id,
    name,
    label: name,
    version: CAPABILITY_CONTRACT_VERSION,
    kind,
    status,
    enabled,
    available,
    description,
    features: [...features],
    actions: [...actions],
    views: actions.map((candidate) => ({
      id: candidate.id,
      kind: candidate.method === "GET" ? ("list" as const) : ("command" as const),
      title: candidate.id,
      description: candidate.description,
      enabled: candidate.available,
      available: candidate.available,
    })),
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    ...(options.reason === undefined ? {} : { reason: options.reason }),
  };
}

/** Stable descriptors for the host-owned adapters exposed by SyPi Remote. */
export function createCoreCapabilityModules(
  availability: CoreCapabilityAvailability,
): readonly CapabilityModule[] {
  const trust = availability.projectTrusted;
  const extensionMetadata = availability.extensions ?? { commands: [], tools: [], sources: [] };
  const multiAgentStatus: CapabilityStatus = availability.multiAgent ? "available" : "unavailable";
  const terminalStatus: CapabilityStatus =
    trust && availability.terminal ? "available" : "unavailable";
  const terminalReason = trust
    ? availability.terminal
      ? undefined
      : "terminal adapter is unavailable"
    : "terminal access requires a trusted project";
  return [
    module(
      "multi-agent",
      "Multi-agent",
      "Discover and control active delegated agents.",
      "core",
      [
        action(
          "snapshot",
          "GET",
          "/api/snapshot",
          "Read the active agent roster.",
          availability.multiAgent,
        ),
        action(
          "command",
          "POST",
          "/api/agents",
          "Run a lifecycle command against an active agent.",
          availability.multiAgent,
          { input: { type: "object", description: "A discriminated multi-agent command." } },
        ),
      ],
      ["list", "spawn", "send", "cancel", "rename", "reorder", "merge", "prune"],
      {
        status: multiAgentStatus,
        ...(availability.multiAgent ? {} : { reason: "multi-agent adapter is unavailable" }),
      },
    ),
    module(
      "session",
      "Session",
      "Read transcript state and control session lifecycle.",
      "core",
      [
        action("snapshot", "GET", "/api/snapshot", "Read the current session snapshot.", true),
        action("entries", "GET", "/api/entries", "Read a bounded transcript window.", true),
        action("new", "POST", "/api/sessions/new", "Create a new session.", true),
        action(
          "switch",
          "POST",
          "/api/sessions/switch",
          "Switch to another session in this project.",
          true,
          { input: { type: "object", properties: { path: { type: "string" } } } },
        ),
      ],
      ["read", "new", "switch"],
    ),
    module(
      "files",
      "Files",
      "Browse and edit project files with containment and etag checks.",
      "core",
      [
        action("list", "GET", "/api/files", "List project files.", true),
        action("read", "GET", "/api/file", "Read one project file.", true),
        action("write", "PUT", "/api/file", "Write one project file.", trust, {
          requiresTrust: true,
          input: { type: "object" },
        }),
      ],
      ["browse", "read", "write"],
      {
        status: trust ? "available" : "degraded",
        ...(trust ? {} : { reason: "file writes require a trusted project" }),
      },
    ),
    module(
      "diff",
      "Diff",
      "Read the project working-tree diff.",
      "core",
      [action("read", "GET", "/api/diff", "Read a working-tree diff.", true)],
      ["read"],
    ),
    module(
      "terminal",
      "Terminal",
      "Open and control a project shell through the authenticated host.",
      "core",
      [
        action(
          "start",
          "POST",
          "/api/terminal",
          "Start a terminal.",
          trust && availability.terminal,
          {
            requiresTrust: true,
            input: { type: "object" },
          },
        ),
        action(
          "write",
          "POST",
          "/api/terminal",
          "Write terminal input.",
          trust && availability.terminal,
          {
            requiresTrust: true,
            input: { type: "object" },
          },
        ),
        action(
          "resize",
          "POST",
          "/api/terminal",
          "Resize a terminal.",
          trust && availability.terminal,
          {
            requiresTrust: true,
            input: { type: "object" },
          },
        ),
        action(
          "stop",
          "POST",
          "/api/terminal",
          "Stop a terminal.",
          trust && availability.terminal,
          {
            requiresTrust: true,
            input: { type: "object" },
          },
        ),
      ],
      ["pty", "shell"],
      {
        status: terminalStatus,
        ...(terminalReason === undefined ? {} : { reason: terminalReason }),
      },
    ),
    module(
      "notifications",
      "Notifications",
      "Register a paired device for host-generated notifications.",
      "core",
      [
        action(
          "subscribe",
          "POST",
          "/api/push",
          "Register a Web Push subscription.",
          availability.notifications,
          {
            input: { type: "object" },
          },
        ),
      ],
      ["push", "turn-complete"],
      {
        status: availability.notifications ? "available" : "unavailable",
        ...(availability.notifications ? {} : { reason: "notification adapter is unavailable" }),
      },
    ),
    module(
      "extensions",
      "Extensions",
      "Discover enabled extension commands and tools through a generic surface.",
      "extension",
      [
        action("commands", "GET", "/api/capabilities", "List enabled extension commands.", true),
        action("tools", "GET", "/api/capabilities", "List enabled extension tools.", true),
        action(
          "command",
          "POST",
          "/api/capabilities/invoke",
          "Invoke an enabled slash command by name.",
          true,
          {
            input: {
              type: "object",
              properties: { name: { type: "string" }, args: { type: "string" } },
            },
          },
        ),
      ],
      ["discover", "commands", "tools", "invoke"],
      {
        metadata: {
          commands: extensionMetadata.commands,
          tools: extensionMetadata.tools,
          sources: extensionMetadata.sources,
        },
      },
    ),
  ];
}

export interface RemoteDecisionRequest {
  readonly id: string;
  readonly kind: "permission" | "confirm" | "question";
  readonly agentName: string;
  readonly prompt: string;
  readonly [key: string]: CapabilityValue;
}

export interface RemoteDecisionResponse {
  readonly requestId: string;
  readonly value: string;
}

export interface RemoteAgentProvider {
  command(
    value: unknown,
  ): Promise<{ readonly ok: boolean; readonly [key: string]: CapabilityValue }>;
}

/** Optional host adapter. The core API does not require multi-agent support. */
export interface RemoteMultiAgentAdapter {
  snapshots(): readonly unknown[];
  provider(sessionId: string): RemoteAgentProvider | undefined;
  subscribe(listener: (event: { readonly type: string }) => void): () => void;
  registerResponder(options: {
    readonly sessionId: string;
    readonly respond: (
      request: RemoteDecisionRequest,
    ) => Promise<RemoteDecisionResponse | undefined>;
  }): () => void;
}

export const emptyMultiAgentAdapter: RemoteMultiAgentAdapter = {
  snapshots: () => [],
  provider: () => undefined,
  subscribe: () => () => {},
  registerResponder: () => () => {},
};
