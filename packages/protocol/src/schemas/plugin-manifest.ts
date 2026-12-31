import type { ContributionDescriptor } from "../plugin-contribution-contract.ts";
import type { PluginSettingField } from "./plugin-settings.ts";
export interface PluginManifestIdentity {
  readonly origin: string;
  readonly id: string;
  readonly version: string;
  /** A digest the author states for the package. SyPi verifies the archive's own digest, not this one. */
  readonly digest?: string;
}

/** Passed as SYPI_PLUGIN_STATE_MIGRATION to the approved one-shot process entry. */
export interface PluginStateMigrationContext {
  readonly fromSchema: number;
  readonly toSchema: number;
  readonly documents: readonly {
    readonly path: string;
    readonly profileId: string;
    readonly namespace: string;
    readonly key: string;
  }[];
  readonly directories: readonly { readonly path: string; readonly profileId: string }[];
}

/** Self-reported values; `measured` is not independent runtime measurement evidence. */
export type PluginManifestContributionDeclaration =
  | { readonly status: "measured" | "estimated"; readonly value: number }
  | { readonly status: "unknown" };

type PluginManifestEntry =
  | { readonly kind: "declarative" }
  | { readonly kind: "process"; readonly command: string; readonly args: readonly string[] };

interface PluginManifestRuntime {
  readonly kind: string;
  readonly range: string;
  readonly managed: boolean;
}

interface PluginManifestCommand {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** A semantic icon id the client draws before the command; an id it does not know shows a generic glyph. */
  readonly icon?: string;
  /** Other slash names that run the command; same shape as `name`, never another command's name. */
  readonly aliases?: readonly string[];
}

interface PluginManifestHook {
  readonly event: string;
  readonly activation: string;
  /** `message.committed` only: the package is given the committed message text. */
  readonly includeText?: true;
  /** `message.before_request` only: the package is given tool results and may rewrite request text. */
  readonly includeResults?: true;
}

/**
 * Suggested default role for a package's child-work contributions. The host binds it to the
 * profile's own model only when the package is enabled with none of its roles bound; the
 * suggestion grants nothing beyond what the host already allows.
 */
export interface PluginManifestChildRole {
  readonly roleId: string;
  readonly label: string;
  readonly instructions: string;
  /** Host core tools the role may use; `read` applies only where a read grant exists. */
  readonly tools: readonly ("read" | "todo")[];
  /** Ids of the package's declared commands or tools the role serves. */
  readonly contributionIds: readonly string[];
}

/**
 * Values the host can hand a package at start, by name from this closed list. The host provides a
 * declared value to any package that declares it and to no other; install review lists them.
 * - userThemesDirectory: the user's themes folder (SYPI_PLUGIN_THEMES_DIR), when one is recorded.
 * - sshAgentSocket: the runtime's SSH agent socket (SYPI_PLUGIN_SSH_AUTH_SOCK), only an offer.
 * - packageSettings: the package's own settings file `<state>/<package id>.json` merged with the
 *   workspace id, as JSON (SYPI_PLUGIN_SETTINGS).
 * - dataDirectory: a private folder `<state>/data/<package id>` the package keeps its own files in
 *   (SYPI_PLUGIN_DATA_DIR); the host never reads or prunes it.
 * - homeDirectory: the runtime's own home folder (SYPI_PLUGIN_HOME), for packages that read
 *   per-user files such as `~/.ssh/config` without asking the operating system for another home.
 * - environmentPassthrough: the runtime's environment variables the user named in the package's own
 *   settings `envPassthroughNames`, `passEnv` and `envPassthroughPrefixes` (lists or comma-separated), as a JSON
 *   object (SYPI_PLUGIN_ENVIRONMENT), fixed when the package starts.
 */
export const PLUGIN_HOST_VALUES = [
  "userThemesDirectory",
  "sshAgentSocket",
  "packageSettings",
  "dataDirectory",
  "homeDirectory",
  "environmentPassthrough",
] as const;
export type PluginHostValue = (typeof PLUGIN_HOST_VALUES)[number];

/**
 * Guided setup recipes a package may declare it supports. The client's guided setup for a recipe
 * writes its settings into whichever installed package declares it; no package is named in core.
 * - git-host: settings `{baseUrl, repository?, read, writes}` over network destinations; the API
 *   lives under `<baseUrl>/api/v1/`.
 * - git-host-api: the same settings, but `baseUrl` is the API root itself (the address the person
 *   types), and the write destinations also cover creating issues and posting reviews.
 * - git-host-api-directory: `git-host-api`, and the package accepts a `writes` entry with
 *   `urlPrefix: true`, so the setup may add one POST destination for the repository's API directory.
 * - http-api: settings `{destinations}`, a list of `{destinationId, destinationRevision, method, url}`
 *   at a folder prefix, one per method (GET, POST, PUT, PATCH, DELETE); the person's API token, when
 *   there is one, is stored as a credential on those destinations. Running the setup again for
 *   another address adds its destinations to the list.
 * - work-tracker: settings `{baseUrl, workspace, read, writes}` over network destinations; `writes`
 *   entries are `{destinationId, destinationRevision, url, method}` at a folder prefix, and the
 *   server's API key is stored as an `X-API-Key` credential.
 */
export const PLUGIN_GUIDED_SETUPS = [
  "git-host",
  "git-host-api",
  "git-host-api-directory",
  "http-api",
  "work-tracker",
] as const;
export type PluginGuidedSetup = (typeof PLUGIN_GUIDED_SETUPS)[number];

/**
 * Roles a package may fill for the client, so core names no package.
 * - goal-control: the command (`goal`-style: its text argument is an objective, `status`, `resume`
 *   or `stop`) drives the session's durable goal; the package publishes the `goal-progress` panel.
 * - memory-store: the command lists memories page by page; the package also declares the commands
 *   `memory-update`, `memory-delete`, `memory-reflect-apply` (its text argument is the id of the
 *   proposal the person saw) and `memory-reflect-discard`, and publishes the `memory` panel.
 * - plan-view: the package publishes the `plan-mode` panel the client reads the plan phase from.
 */
export const PLUGIN_ROLES = ["goal-control", "memory-store", "plan-view"] as const;
export type PluginRole = (typeof PLUGIN_ROLES)[number];

/** The panel (view id) a package filling the role publishes for the client to read; absent for none. */
export const PLUGIN_ROLE_VIEWS: Readonly<Partial<Record<PluginRole, string>>> = {
  "goal-control": "goal-progress",
  "memory-store": "memory",
  "plan-view": "plan-mode",
};

/** A role the package fills with one of its own commands (by name). */
export interface PluginManifestProvision {
  readonly role: PluginRole;
  readonly command: string;
}

/**
 * A secret the package asks the person to enter (a database password, an API token). The host keeps
 * it in its credential store, never shows it back, and hands it to the package only when it asks at
 * call time (`secret.read`, which needs the `secret.read` capability); the package's results and
 * logs have the value masked. A `keyed` secret has one value per name (a connection, an environment).
 */
export interface PluginSecretSetting {
  readonly id: string;
  readonly label: string;
  readonly keyed: boolean;
}

/**
 * A two-way messaging channel the package holds: one outbound connection the host opens for it, to a
 * host listed here, carrying people's messages in and the agent's replies out. Who may talk to it and
 * who may answer approvals are package settings the manifest must declare as text fields named
 * `<id>Senders` and `<id>Approvers` (comma separated sender ids).
 */
export interface PluginManifestChannel {
  /** Lower case letters and digits, starting with a letter. */
  readonly id: string;
  readonly label: string;
  /** Hosts the connection may reach: an exact name, or `*.suffix` for subdomains of suffix. */
  readonly hosts: readonly string[];
}

/** Bounds of a package's declared default network response cap, in bytes: one host frame carries at most the maximum. */
export const PLUGIN_RESPONSE_BYTES = { min: 1024, max: 48 * 1024 } as const;

/** What a context menu item of a package can be offered on; the target's text is the command's argument. */
export const PLUGIN_MENU_TARGETS = ["message", "code", "path", "link"] as const;
export type PluginMenuTarget = (typeof PLUGIN_MENU_TARGETS)[number];

/**
 * A context menu item the package adds: `label` appears in the menu under the package's name on
 * a `target`, and choosing it runs the package's own command `command` (by name) with the target's
 * text (a message's text, a code block, a file path, a link) as its argument, through the same
 * consent as typing the command. With `prefill` the item runs nothing: it puts `/<command> <prefill> `
 * followed by the text in the message being written, for the person to finish and send.
 */
export interface PluginManifestMenu {
  readonly id: string;
  readonly target: PluginMenuTarget;
  readonly label: string;
  readonly command: string;
  readonly prefill?: string;
}

/** Version of the `clientSurfaces` declaration; a package naming another is refused. */
export const CLIENT_SURFACES_VERSION = 1;

/** A full-screen page the package adds: opened from the palette or by `/<slash>`, closed with Esc. */
export interface PluginClientPage {
  /** Lower case letters, digits and `-`, starting with a letter; unique among the package's pages. */
  readonly id: string;
  readonly title: string;
  /** Slash names (at most 4) that open the page; they may not shadow another command. */
  readonly slash: readonly string[];
  /** A semantic icon id of the client's icon pack, drawn beside the palette entry. */
  readonly icon?: string;
  /**
   * The id of a view the package publishes: the host draws the page from that view's portable
   * nodes. Absent means the page is drawn by the package's client `module`.
   */
  readonly view?: string;
}

/** A program kind the package may open on the host's terminal surface; its command line is the person's setting, never the package's. */
export interface PluginClientTerminal {
  readonly id: string;
  readonly title: string;
}

/**
 * Screens a package adds to the client itself: full-screen pages and terminal surfaces. `module`
 * names a client-side half that ships with the client; a package naming a module the client does
 * not have adds nothing. Without a `module`, every page names a `view` and the host draws it.
 * The surfaces exist only while the package is enabled.
 */
export interface PluginManifestClientSurfaces {
  readonly version: typeof CLIENT_SURFACES_VERSION;
  readonly module?: string;
  readonly pages: readonly PluginClientPage[];
  readonly terminals: readonly PluginClientTerminal[];
}

export const PLUGIN_UI_MODES = ["full", "minimal", "zen"] as const;
export type PluginUiMode = (typeof PLUGIN_UI_MODES)[number];

/**
 * What a package's own code does on this computer, outside SyPi's managed calls. Shown to the person
 * before installing; it is information, never a grant. Only the host's plugin sandbox reads it as a limit.
 */
export const PLUGIN_MACHINE_USE_KEYS = [
  "programs",
  "network",
  "listen",
  "workspaceWrites",
  "outsideWrites",
  "reads",
  "environment",
] as const;
export type PluginMachineUse = {
  readonly [Key in (typeof PLUGIN_MACHINE_USE_KEYS)[number]]?: readonly string[];
};

export interface PluginManifest {
  readonly manifestVersion: 1;
  readonly identity: PluginManifestIdentity;
  readonly hostProtocol: string;
  readonly platforms: readonly string[];
  readonly dependencies: readonly PluginManifestIdentity[];
  readonly entry: PluginManifestEntry;
  readonly runtimes: readonly PluginManifestRuntime[];
  readonly commands: readonly PluginManifestCommand[];
  readonly tools: readonly Extract<ContributionDescriptor, { kind: "tool" }>[];
  readonly loops?: readonly Extract<ContributionDescriptor, { kind: "loop" }>[];
  readonly childRoles?: readonly PluginManifestChildRole[];
  readonly providers?: readonly Extract<ContributionDescriptor, { kind: "provider" }>[];
  readonly hooks: readonly PluginManifestHook[];
  readonly ui: {
    readonly portable: boolean;
    readonly surfaces: readonly string[];
    readonly richRenderers?: readonly "table"[];
    readonly layouts?: readonly Extract<ContributionDescriptor, { kind: "layout" }>[];
    /** The presentations the package's UI is drawn in; absent means all of them. Host-drawn (portable) UI needs no author work. */
    readonly modes?: readonly PluginUiMode[];
  };
  readonly state: {
    readonly schema: number;
    readonly concurrentGenerationWrites: boolean;
    readonly migrateFrom?: readonly number[];
    readonly migration?: Extract<PluginManifestEntry, { kind: "process" }>;
  };
  readonly requestedCapabilities: readonly string[];
  /** Host-provided values the package receives at start; absent means none. At most one of each. */
  readonly hostValues?: readonly PluginHostValue[];
  /** The guided setup recipe the package supports, when it does. */
  readonly guidedSetup?: PluginGuidedSetup;
  /** Roles the package fills with its own commands; absent means none. */
  readonly provides?: readonly PluginManifestProvision[];
  /** Secrets the package asks the person to enter in Settings; absent means none. */
  readonly secretSettings?: readonly PluginSecretSetting[];
  /** Messaging channels the package holds (needs the `channel` capability); absent means none. */
  readonly channels?: readonly PluginManifestChannel[];
  /** The package's own settings, drawn as a form in Settings > Plugins and saved to its profile package settings; absent means none. */
  readonly settings?: readonly PluginSettingField[];
  /** The package's default cap on a GET response body, within `PLUGIN_RESPONSE_BYTES`; a destination's own cap wins. */
  readonly maxResponseBytes?: number;
  /** How the package is named where people read it (a panel header, a tool card); absent means its id. */
  readonly displayName?: string;
  /** Human titles for tools by contribution id, e.g. `ssh.exec` -> "Run on host". */
  readonly toolTitles?: Readonly<Record<string, string>>;
  /** Context menu items the package adds; absent means none. */
  readonly menus?: readonly PluginManifestMenu[];
  /** Pages and terminal surfaces the package adds to the client; absent means none. */
  readonly clientSurfaces?: PluginManifestClientSurfaces;
  /** Direct use of the machine; absent means the package declares none. */
  readonly machineUse?: PluginMachineUse;
  /** Versions of SyPi the package works with; install refuses others. */
  readonly engines?: { readonly sypi: string };
  /** Absent means the exact requestedCapabilities list; inheritance requires an empty list. */
  readonly permissionMode?: "inherit-profile";
  readonly impact: {
    readonly staticPrompt: readonly string[];
    readonly conditionalPrompt: readonly {
      readonly trigger: string;
      readonly measurement: string;
    }[];
    readonly modelCalls: { readonly beforeInvocation: string; readonly afterInvocation: string };
    readonly contextBytes: PluginManifestContributionDeclaration;
    readonly tokens: PluginManifestContributionDeclaration;
  };
}
