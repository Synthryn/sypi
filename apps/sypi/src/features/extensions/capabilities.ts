import type { CapabilityLabels } from "../../config/domains/extension-capabilities.ts";

/**
 * Plain-language descriptions for plugin capability identifiers.
 * Every capability shown in install reviews, plugin detail sheets, and bundle previews passes
 * through here so internal dot-notation keys never appear as raw UI copy.
 */
export interface CapabilityInfo {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly care: boolean;
  /** False when SyPi has no wording for the id: it is shown as unknown and always needs attention. */
  readonly known: boolean;
}

/** The user-editable wording (config `extensions`) that replaces the built-in detail of these capabilities. */
const CONFIG_DETAIL: Readonly<Record<string, keyof CapabilityLabels>> = {
  "tool.catalog": "capabilityToolCatalog",
  "tool.nested": "capabilityToolNested",
  "session.read": "capabilitySessionRead",
  "session.compact": "capabilitySessionCompact",
  "session.name": "capabilitySessionName",
  "run.continue": "capabilityRunContinue",
  "dialog.ask": "capabilityDialogAsk",
};

type CapabilityEntry = Omit<CapabilityInfo, "id" | "known">;

const CAPABILITIES: Readonly<Record<string, CapabilityEntry>> = {
  "presentation.publish": {
    title: "Show panels in the app",
    detail: "Draws its own pages, cards and status items in SyPi.",
    care: false,
  },
  "state.read": {
    title: "Read its saved state",
    detail: "Reads settings and data it stored earlier.",
    care: false,
  },
  "state.write": {
    title: "Save state",
    detail: "Stores settings and results between sessions.",
    care: false,
  },
  "session.read": {
    title: "Read past sessions",
    detail: "Lists recent sessions in this workspace and reads messages you and the agent wrote.",
    care: false,
  },
  "session.compact": {
    title: "Compact the session",
    detail: "Asks SyPi to summarize older messages to free context.",
    care: false,
  },
  "session.handoff": {
    title: "Hand work to a new session",
    detail: "Starts a fresh session carrying a summary of the current one.",
    care: false,
  },
  "session.name": {
    title: "Read or rename the session",
    detail: "Reads the current session title and can replace it.",
    care: false,
  },
  "original.read": {
    title: "Read original messages",
    detail: "Reads full uncompacted message text from this session.",
    care: false,
  },
  "model.submit": {
    title: "Send prompts to the model",
    detail: "Adds prompts directly to the conversation.",
    care: true,
  },
  "model.background": {
    title: "Call the model in the background",
    detail: "Makes extra model calls in the background that use tokens.",
    care: true,
  },
  "model.request": {
    title: "Send model requests",
    detail: "Sends requests directly to a configured model.",
    care: true,
  },
  "job.register": {
    title: "Run background jobs",
    detail: "Starts and monitors background processes while you work.",
    care: true,
  },
  "workspace.read": {
    title: "Read workspace files",
    detail: "Reads files inside the current workspace.",
    care: false,
  },
  "workspace.write": {
    title: "Edit workspace files",
    detail: "Creates, changes or deletes files in the workspace.",
    care: true,
  },
  "workspace.open": {
    title: "Open workspace files",
    detail: "Opens workspace files in your editor.",
    care: false,
  },
  "files.read": {
    title: "Read workspace files",
    detail: "Reads files from the workspace.",
    care: false,
  },
  "files.write": {
    title: "Edit workspace files",
    detail: "Writes files in the workspace.",
    care: true,
  },
  "network.request": {
    title: "Use the network",
    detail: "Sends requests to outside services.",
    care: true,
  },
  "network.fetch": {
    title: "Use the network",
    detail: "Fetches data from outside services.",
    care: true,
  },
  "secret.read": {
    title: "Read stored secrets",
    detail: "Uses tokens or keys you saved for this plugin.",
    care: true,
  },
  "url.open": {
    title: "Open links",
    detail: "Opens URLs in your web browser.",
    care: false,
  },
  "dialog.ask": {
    title: "Ask you questions",
    detail: "Opens prompts and confirmations with its name on them.",
    care: false,
  },
  "tool.catalog": {
    title: "List available tools",
    detail: "Reads the name, description and input format of tools offered in this chat.",
    care: false,
  },
  "tool.nested": {
    title: "Call other tools",
    detail: "Runs other chat tools on your behalf, subject to normal approvals.",
    care: true,
  },
  "tool.call": {
    title: "Call chat tools",
    detail: "Invokes tools available in the current run.",
    care: true,
  },
  "run.continue": {
    title: "Ask to continue a run",
    detail: "Asks to keep the agent working past the turn limit; you confirm each time.",
    care: false,
  },
  "desktop.submit": {
    title: "Submit from the desktop",
    detail: "Sends input from desktop notifications or controls.",
    care: false,
  },
  "child.delegate": {
    title: "Delegate work to subagents",
    detail: "Spawns child agent runs to handle subtasks.",
    care: true,
  },
  "child.roles": {
    title: "Read subagent roles",
    detail: "Lists available subagent roles and presets.",
    care: false,
  },
  "child.start": {
    title: "Start subagents",
    detail: "Launches a child agent session.",
    care: true,
  },
  "child.await": {
    title: "Wait for subagents",
    detail: "Waits for a child agent run to finish and reads its result.",
    care: false,
  },
  "child.status": {
    title: "Check subagent status",
    detail: "Reads progress and state of running subagents.",
    care: false,
  },
  "child.cancel": {
    title: "Cancel subagents",
    detail: "Stops a running child agent.",
    care: false,
  },
  "child.worktree": {
    title: "Use subagent worktrees",
    detail: "Creates isolated workspace worktrees for child agents.",
    care: true,
  },
  "child.handoff": {
    title: "Hand off to a subagent",
    detail: "Transfers context and work to a child agent.",
    care: true,
  },
  "child.message": {
    title: "Message subagents",
    detail: "Sends follow-up instructions to a running child agent.",
    care: false,
  },
  "child.revive": {
    title: "Resume stopped subagents",
    detail: "Restarts a stopped child agent session.",
    care: true,
  },
  channel: {
    title: "Open an external channel",
    detail: "Connects to an external chat channel.",
    care: true,
  },
};

const ACTION_VERBS = new Set([
  "use",
  "read",
  "write",
  "edit",
  "open",
  "start",
  "stop",
  "run",
  "create",
  "delete",
  "remove",
  "list",
  "send",
  "call",
  "publish",
  "register",
  "submit",
  "cancel",
  "fetch",
  "delegate",
  "await",
  "check",
  "ask",
]);

function capitalize(word: string): string {
  return word === "" ? "" : `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
}

/**
 * Formats an unrecognized capability ID into readable sentence-case words without exposing raw
 * dot-notation or underscore-separated identifiers. An id nobody wrote wording for always needs care.
 */
function fallbackCapability(id: string): CapabilityEntry {
  const detail = "SyPi does not recognise this permission. Treat it with care before allowing it.";
  const parts = id
    .trim()
    .split(/[._/-]+/u)
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== "");
  if (parts.length === 0) return { title: "Unknown plugin permission", detail, care: true };
  const [first = "", second, ...rest] = parts;
  const phrase =
    second !== undefined && rest.length === 0 && ACTION_VERBS.has(second)
      ? `${capitalize(second)} ${first}`
      : `${capitalize(first)} ${[second, ...rest].filter((p): p is string => p !== undefined).join(" ")}`.trim();
  return { title: phrase, detail, care: true };
}

/** Human-readable title, explanation, and care flag for any capability identifier. */
export function describeCapability(id: string, labels?: Partial<CapabilityLabels>): CapabilityInfo {
  const known = CAPABILITIES[id];
  if (known === undefined) return { id, ...fallbackCapability(id), known: false };
  const key = CONFIG_DETAIL[id];
  const detail = key === undefined ? undefined : labels?.[key];
  return { id, ...known, detail: detail ?? known.detail, known: true };
}

/**
 * Deduplicates and describes a list of capability identifiers, ordering high-care permissions
 * first so the person sees the most sensitive requests immediately.
 */
export function describeCapabilities(
  ids: readonly string[],
  labels?: Partial<CapabilityLabels>,
): readonly CapabilityInfo[] {
  const seen = new Set<string>();
  const out: CapabilityInfo[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(describeCapability(id, labels));
  }
  return out.toSorted((a, b) => Number(b.care) - Number(a.care));
}

/**
 * What a set of plugins may do, from the manifests read for them (`read`, by plugin id). A plugin
 * whose manifest has not been read, or could not be, shows as one unknown entry that needs care:
 * a package is never described as asking for nothing without its manifest saying so.
 */
export function capabilitiesForPlugins(
  pluginIds: readonly string[],
  read: Readonly<Record<string, readonly string[]>>,
  unreadable: Readonly<Record<string, string>> = {},
  labels?: Partial<CapabilityLabels>,
): readonly CapabilityInfo[] {
  const ids: string[] = [];
  const unknown: CapabilityInfo[] = [];
  for (const pluginId of pluginIds) {
    const caps = read[pluginId];
    if (caps !== undefined) ids.push(...caps);
    else
      unknown.push({
        id: `unread:${pluginId}`,
        title: `${pluginId}: permissions unknown`,
        detail: unreadable[pluginId] ?? "Its permissions have not been read yet.",
        care: true,
        known: false,
      });
  }
  return [...unknown, ...describeCapabilities(ids, labels)];
}
