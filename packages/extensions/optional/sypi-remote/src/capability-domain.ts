import type {
  CapabilityAction,
  CapabilityHttpMethod,
  CapabilityInput,
  CapabilityKind,
  CapabilityModule,
  CapabilityStatus,
  ExtensionCapabilityMetadata,
} from "./capabilities.ts";

export const CAPABILITY_CONTRACT_ID = "sypi.remote.capabilities" as const;
export const CAPABILITY_CONTRACT_VERSION = "1.0" as const;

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

export interface CoreCapabilityAvailability {
  readonly multiAgent: boolean;
  readonly terminal: boolean;
  readonly notifications: boolean;
  readonly projectTrusted: boolean;
  readonly extensions?: ExtensionCapabilityMetadata;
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
        action(
          "abort",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Abort the active turn.",
          true,
        ),
        action(
          "set_thinking_level",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Set the active model thinking level.",
          true,
          { input: { type: "object", properties: { level: { type: "string" } } } },
        ),
        action(
          "compact",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Compact the active session context.",
          true,
          { input: { type: "object", properties: { customInstructions: { type: "string" } } } },
        ),
        action(
          "set_session_name",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Set the active session display name.",
          true,
          { input: { type: "object", properties: { name: { type: "string" } } } },
        ),
        action(
          "get_commands",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Read extension, prompt-template, and skill commands.",
          true,
        ),
        action(
          "get_state",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Read active session control state.",
          true,
        ),
        action(
          "get_entries",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Read the complete active session entry tree.",
          true,
        ),
        action(
          "get_session_stats",
          "POST",
          "/api/sessions/{sessionId}/commands",
          "Read active session statistics.",
          true,
        ),
      ],
      [
        "read",
        "new",
        "switch",
        "abort",
        "thinking",
        "compact",
        "rename",
        "commands",
        "state",
        "entries",
        "stats",
      ],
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
