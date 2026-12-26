import { type ModelRole } from "./model-controls.ts";
import { type ChildWorkEffect } from "./child-work-contract.ts";
import type {
  PluginTurnEffectSpec,
  PluginTurnEffectValue,
} from "./plugin-customization-contract.ts";
import {
  type PluginObserveParams,
  type PluginObserveResult,
  type PluginObserveCancelParams,
  type PluginObserveCancelResult,
  type PluginObservationOrigin,
} from "./plugin-hooks-contract.ts";
import {
  type ContributionMode,
  type ContributionHandshake,
  type ContributionNegotiation,
  type ContributionMutation,
  type ContributionRegistryResult,
} from "./plugin-contribution-contract.ts";
import { type ContributionDelivery } from "./plugin-contribution-snapshot.ts";
import { type PublicActionValue } from "./public-session-views.ts";

export type PluginHostId = string;
export type PluginHostRevision = PluginHostId;
export interface PluginHostVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}
export interface PluginHostProtocol {
  readonly major: number;
  readonly minor: number;
}
export interface PluginHostPackage {
  readonly origin: PluginHostId;
  readonly id: PluginHostId;
  readonly version: PluginHostVersion;
  readonly digest: PluginHostRevision;
}
export interface PluginHostScope {
  readonly runtimeId: PluginHostId;
  readonly historyId: PluginHostId;
  readonly sessionId: PluginHostId;
  readonly profileId: PluginHostId;
  readonly runId: PluginHostId;
  readonly operationId: PluginHostId;
  readonly generation: PluginHostId;
  readonly configRevision: PluginHostRevision;
}
export interface PluginHostHandler {
  readonly id: PluginHostId;
  readonly inputContract: PluginHostRevision;
  readonly outputContract: PluginHostRevision;
}
export interface PluginHostInstance {
  readonly runtimeId: PluginHostId;
  readonly instanceId: PluginHostId;
  readonly profileId: PluginHostId;
  readonly generation: PluginHostId;
  readonly configRevision: PluginHostRevision;
  readonly stateNamespace: PluginHostId;
  readonly package: PluginHostPackage;
}
export interface PluginHostLimits {
  readonly frameBytes: number;
  readonly nesting: number;
  readonly identifierBytes: number;
  readonly collectionEntries: number;
}
export const PLUGIN_HOST_BOOTSTRAP_LIMITS: PluginHostLimits = Object.freeze({
  frameBytes: 65_536,
  nesting: 16,
  identifierBytes: 256,
  collectionEntries: 128,
});
/** Longest a plugin invocation may be given; effects inside it keep their own, shorter caps. */
export const PLUGIN_HOST_MAX_DEADLINE_MS = 1_800_000;
export type PluginHostAction =
  | "operation.read"
  | "operation.state.write"
  | "contribution.describe"
  | "handler.invoke"
  | "workspace.read-or-replace"
  | "command.execute"
  | "operation.cancel-own";
export interface PluginHostGrants {
  readonly revision: PluginHostRevision;
  readonly actions: readonly PluginHostAction[];
}
export type PluginHostFeature =
  | "host.supervision.v1"
  | "host.effects.v1"
  | "host.observation.v1"
  | "host.contributions.v1"
  | "host.child-work.v1"
  | "host.configuration.v1";
export type PluginHostJson =
  | null
  | boolean
  | string
  | number
  | readonly PluginHostJson[]
  | { readonly [key: string]: PluginHostJson };
export type PluginHostErrorKind =
  | "unsupported-version"
  | "unsupported-required-feature"
  | "not-ready"
  | "not-authorized"
  | "stale-instance"
  | "stale-scope"
  | "stale-contract"
  | "unknown-handler"
  | "limit-exceeded"
  | "cancelled"
  | "deadline-exceeded"
  | "unavailable"
  | "protocol-state"
  | "revision-conflict"
  | "undeclared-contribution"
  | "reentry"
  | "occurrence-conflict"
  | "already-terminal";
export interface PluginHostError {
  readonly code: number;
  readonly message: string;
  readonly data?: { readonly kind: PluginHostErrorKind };
}
export interface PluginHostMutation {
  readonly occurrenceId: PluginHostId;
  readonly actionId: PluginHostId;
  readonly packageDigest: PluginHostId;
  readonly generation: PluginHostId;
  readonly operationId: PluginHostId | null;
  readonly runId: PluginHostId | null;
  readonly beforeRevision: PluginHostRevision | null;
  readonly afterRevision: PluginHostRevision;
}
/** A job the package runs itself, shown in the Jobs tray under the title; `plugin.job.update` reports on it. */
export interface PluginHostJobRegister {
  readonly kind: "job.register";
  readonly jobId: PluginHostId;
  readonly title: string;
  /** Whether the tray's stop reaches the package (`plugin.job.stop`); without it the job has no stop. */
  readonly stoppable: boolean;
  /** Whether `@jobs/<id>/stdin` writes reach the package (`plugin.job.input`). */
  readonly takesInput?: boolean;
}
/** Opens a workspace file in the client's editor pane, at `line` when given. */
export interface PluginHostWorkspaceOpen {
  readonly kind: "workspace.open";
  readonly path: string;
  readonly line?: number;
}
/**
 * Opens an https address (http only for loopback) in the person's browser once they approve its origin;
 * on a remote session the client shows the address and copies it instead.
 */
interface PluginHostUrlOpen {
  readonly kind: "url.open";
  readonly url: string;
}
/**
 * Applies the person's command rules to `argv` and, once approved, returns the program and arguments
 * to start in its place, wrapped in the sandbox the person chose.
 */
interface PluginHostCommandPrepare {
  readonly kind: "command.prepare";
  readonly argv: readonly string[];
  /** The workspace or a folder inside it. */
  readonly cwd: string;
}
/**
 * Starts a new session in the same workspace and profile, handed off from this one (the same link
 * `/handoff` makes) and seeded with `note` as its first message, once the person approves it. The
 * current session keeps its history; the note is what the new one starts from.
 */
export interface PluginHostSessionHandoff {
  readonly kind: "session.handoff";
  readonly note: string;
}
/**
 * Writes a workspace file once the person approves it in the usual approval dock. `expectedDigest`
 * is the SHA-256 (hex) of the file as the package last read it, or null when it must not exist yet.
 * With `oldText` the one place it occurs is replaced by `newText`; without it `newText` is the file.
 */
export interface PluginHostWorkspaceWrite {
  readonly kind: "workspace.write";
  readonly path: string;
  readonly expectedDigest: string | null;
  readonly oldText?: string;
  readonly newText: string;
}
/** The secret the person stored for a secret setting the manifest declares (`name` picks one of a keyed setting). */
export interface PluginHostSecretRead {
  readonly kind: "secret.read";
  readonly secretId: PluginHostId;
  readonly name: string;
}
/** One choice of a select dialog. */
export interface PluginHostDialogOption {
  readonly label: string;
  readonly description?: string;
}
/**
 * Asks the person one question and waits for the answer. `select` picks one option (or several with
 * `multiple`), `confirm` is a yes/no, `input` takes a line of text. The client shows it in the same
 * question card the agent's own questions use, naming the package that asks; nothing is shown when no
 * client is attached.
 */
export interface PluginHostDialogAsk {
  readonly kind: "dialog.ask";
  readonly dialog: "select" | "confirm" | "input";
  readonly title: string;
  readonly message?: string;
  /** `select` only: 1 to 16 options with distinct labels. */
  readonly options?: readonly PluginHostDialogOption[];
  /** `select` only: more than one option may be picked. */
  readonly multiple?: boolean;
  /** `confirm` only: labels of the two buttons (default "Yes" and "No"). */
  readonly confirmLabel?: string;
  readonly declineLabel?: string;
  /** Seconds before the dialog answers itself `timed-out`: 1 to 600, default 120. */
  readonly timeoutSeconds?: number;
}
/**
 * What the person did. `answered`: `selected` holds the chosen labels (`confirm`: the label of the pressed
 * button) and `text` the typed words (`input`); `confirmed` is set for `confirm` only. `skipped`: they
 * dismissed it. `timed-out`: nobody answered in time (a `confirm` is then declined). `unavailable`: no
 * client was attached to ask. A stopped call is cancelled by the host instead of returning a value.
 */
export interface PluginHostDialogValue {
  readonly outcome: "answered" | "skipped" | "timed-out" | "unavailable";
  readonly selected: readonly string[];
  readonly text: string | null;
  readonly confirmed?: boolean;
}
export type PluginHostJobStatus = "running" | "exited" | "failed" | "cancelled" | "timed_out";
/**
 * What a package's tool call in progress (or a request hook) may learn about the tools of its own
 * run: the model-facing name, description and input schema (JSON text) of each, never its own tools.
 */
export interface PluginHostToolCatalog {
  readonly kind: "tool.catalog";
}
/**
 * Calls another tool of the same run from inside a tool call. The call is admitted, approved and
 * recorded exactly as if the model had made it; `argumentsJson` is the call's arguments as JSON text.
 */
export interface PluginHostToolNested {
  readonly kind: "tool.nested";
  readonly name: string;
  readonly argumentsJson: string;
}
/** Most sessions one `session.list` returns, and the largest transcript one `session.read` carries (characters). */
export const SESSION_LIST_MAX = 32;
export const SESSION_READ_MAX_CHARS = 12_000;
/**
 * Past sessions of the calling package's own profile in this workspace. Without `sessionId` it lists
 * the most recent ones; with it, it reads that session's user and assistant text, cut to `maxChars`.
 * Never tool output, attachments or another profile's sessions.
 */
export interface PluginHostSessionRead {
  readonly kind: "session.read";
  readonly sessionId?: string;
  /** Listing only: how many sessions, newest first (default 16). */
  readonly limit?: number;
  /** Reading only: transcript cap in characters (default 8000). */
  readonly maxChars?: number;
}
export interface PluginHostSessionListValue {
  readonly sessions: readonly {
    readonly id: string;
    /** The title the person gave it; empty when it has none. */
    readonly title: string;
    /** Position of its latest turn in this workspace's history: larger is more recent. Not a time. */
    readonly lastActivity: string;
    /** Turns (prompt and reply pairs) recorded for this profile in it. */
    readonly turns: number;
  }[];
}
export interface PluginHostSessionTranscriptValue {
  readonly sessionId: string;
  readonly title: string;
  /** `User:` and `Assistant:` paragraphs, oldest first. */
  readonly text: string;
  /** The transcript was longer than `maxChars`. */
  readonly truncated: boolean;
}
export interface PluginHostToolCatalogValue {
  /** Whether the calling package's own model tool is part of this run, so its instructions apply. */
  readonly selected: boolean;
  readonly tools: readonly {
    readonly name: string;
    readonly description: string;
    /** The input schema as JSON text; empty when it was too large to carry. */
    readonly schema: string;
  }[];
  /** Tools left out because the reply would not fit one frame. */
  readonly omitted: number;
}
export interface PluginHostToolNestedValue {
  readonly status: "completed" | "denied" | "failed" | "cancelled" | "unknown" | "invalid";
  /** The tool's result as JSON text, or why it did not run. */
  readonly text: string;
}
/**
 * Compacts the session's conversation at its next request, as the person's own compact command does;
 * nothing is sent now. `instructions` (up to 1024 characters) steer the summary. Answers `requested`, or
 * `unavailable` when no such session is open.
 */
interface PluginHostSessionCompact {
  readonly kind: "session.compact";
  readonly instructions?: string;
}
/**
 * Reads or sets the title of the session the call belongs to. Without `name` it answers `{text}` (empty
 * when untitled); with it the title is replaced and the answer is `requested`, or `unavailable` when the
 * session has no saved messages yet.
 */
interface PluginHostSessionName {
  readonly kind: "session.name";
  readonly name?: string;
}

export type PluginHostEffectSpec =
  | PluginHostSessionRead
  | PluginHostSessionCompact
  | PluginHostSessionName
  | PluginHostToolCatalog
  | PluginHostToolNested
  | PluginTurnEffectSpec
  | {
      readonly kind: "model.submit";
      readonly text: string;
      readonly admission: "read-only";
      /** The model role to answer with (`fast` for a title or a commit message); absent: the profile's own model. */
      readonly role?: ModelRole;
    }
  | {
      readonly kind: "model.background";
      readonly text: string;
      /** The model role to ask; absent: `fast`. */
      readonly role?: ModelRole;
      /** Answer cap in tokens; the host never allows more than the person's own cap. */
      readonly maxOutputTokens?: number;
    }
  | ChildWorkEffect
  | {
      readonly kind: "original.read";
      readonly submissionId: string;
      readonly effectId: string;
      readonly offset: number;
      readonly length: number;
    }
  | { readonly kind: "state.read"; readonly key: PluginHostId }
  | {
      readonly kind: "state.compare-exchange";
      readonly key: PluginHostId;
      readonly expectedRevision: PluginHostRevision | null;
      readonly value: PluginHostJson;
    }
  | {
      readonly kind: "presentation.publish";
      readonly registrationId: PluginHostId;
      readonly expectedRevision: PluginHostRevision;
      readonly delivery: ContributionDelivery;
    }
  | { readonly kind: "desktop.submit"; readonly title: string; readonly body: string }
  | PluginHostJobRegister
  | PluginHostWorkspaceOpen
  | PluginHostUrlOpen
  | PluginHostCommandPrepare
  | PluginHostSessionHandoff
  | PluginHostWorkspaceWrite
  | PluginHostSecretRead
  | PluginHostDialogAsk
  | {
      readonly kind: "network.request";
      readonly destinationId: PluginHostId;
      readonly destinationRevision: PluginHostRevision;
      readonly method: "POST" | "GET" | "PATCH" | "PUT" | "DELETE";
      readonly url?: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
      /** Absolute workspace file sent as the body (`body` must be empty); needs the destination's `maxFileBytes`. */
      readonly bodyFile?: string;
      /** Absolute workspace path a 2xx response body is saved to, never overwriting; needs `maxFileBytes`. */
      readonly saveTo?: string;
      /** Also report the response headers (cookies and credentials left out) and whether the body was cut. */
      readonly responseHeaders?: true;
    };
export type PluginHostEffectValue =
  | PluginHostSessionListValue
  | PluginHostSessionTranscriptValue
  | PluginHostToolCatalogValue
  | PluginHostToolNestedValue
  | PluginHostDialogValue
  | PluginTurnEffectValue
  | { readonly text: string }
  | {
      readonly revision: PluginHostRevision | null;
      readonly value: PluginHostJson;
      readonly mutation: PluginHostMutation | null;
    }
  | { readonly revision: PluginHostRevision; readonly mutation: PluginHostMutation }
  | {
      readonly deliveryId: PluginHostId;
      readonly revision: PluginHostRevision;
      readonly status: "accepted" | "unavailable";
    }
  | { readonly status: "submitted" }
  | { readonly status: "registered" | "requested" | "unavailable" }
  | { readonly status: "written"; readonly digest: string; readonly bytes: number }
  | { readonly secret: string | null }
  | {
      readonly statusCode: number;
      readonly body: string;
      /** Bytes written to `saveTo` when the response was saved. */
      readonly savedBytes?: number;
      /** The response headers, lower-cased, when the request set `responseHeaders`. */
      readonly headers?: Readonly<Record<string, string>>;
      /** Where a redirect points; only the public-web destination reports it. */
      readonly location?: string;
      /** A public page too large for one frame as plain text. */
      readonly bodyEncoding?: "gzip-base64";
    };
export interface PluginHostOccurrenceReference {
  readonly instanceId: PluginHostId;
  readonly occurrenceId: PluginHostId;
}
export interface PluginHostObserveParams
  extends PluginObserveParams, PluginHostOccurrenceReference {
  readonly subscriptionId: PluginHostId;
  readonly streamId: PluginHostId;
  readonly sequence: string;
  readonly origin: PluginObservationOrigin;
}
export interface PluginHostMethodMap {
  "host.configuration.read": {
    params: PluginHostOccurrenceReference & {
      /** Also give the names of the tools installed packages offer, so a package can tell what is there. */
      readonly includeInstalledTools?: true;
    };
    result: PluginHostOccurrenceReference & {
      readonly configRevision: PluginHostRevision;
      readonly configuration: PluginHostJson;
      /** Present exactly when asked for: tool names of the active packages in this profile, not core tools. */
      readonly installedTools?: readonly string[];
    };
  };
  "host.effect.admit": {
    params: PluginHostOccurrenceReference & {
      readonly remainingMs: number;
      readonly effect: PluginHostEffectSpec;
    };
    result: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly actionRevision: PluginHostRevision;
      readonly remainingMs: number;
    };
  };
  "host.effect.execute": {
    params: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly actionRevision: PluginHostRevision;
      readonly remainingMs: number;
    };
    result: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly status: "completed" | "refused" | "failed" | "cancelled" | "unknown";
      readonly effects: "none" | "known" | "unknown";
      readonly value: PluginHostJson;
      readonly reason: PluginHostId | null;
    };
  };
  "host.effect.cancel": {
    params: PluginHostOccurrenceReference & {
      readonly actionId: PluginHostId;
      readonly reason: "user" | "deadline";
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly actionId: PluginHostId;
      readonly status: "accepted" | "already-terminal";
    };
  };
  "host.events.subscribe": {
    params: {
      readonly instanceId: PluginHostId;
      readonly registrationId: PluginHostId;
      readonly expectedRevision: PluginHostRevision;
      readonly remainingMs: number;
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly subscriptionId: PluginHostId;
      readonly streamId: PluginHostId;
      readonly sequence: "0";
    };
  };
  "host.events.unsubscribe": {
    params: { readonly instanceId: PluginHostId; readonly subscriptionId: PluginHostId };
    result: {
      readonly instanceId: PluginHostId;
      readonly subscriptionId: PluginHostId;
      readonly status: "unsubscribed" | "already-terminal";
    };
  };
  "host.keepAlive": {
    params: { readonly instanceId: PluginHostId; readonly reason: string };
    result: { readonly instanceId: PluginHostId; readonly holdId: PluginHostId };
  };
  "host.keepAlive.release": {
    params: { readonly instanceId: PluginHostId; readonly holdId: PluginHostId };
    result: {
      readonly instanceId: PluginHostId;
      readonly holdId: PluginHostId;
      readonly status: "released" | "already-released";
    };
  };
  "plugin.observe": { params: PluginHostObserveParams; result: PluginObserveResult };
  "plugin.observe.cancel": { params: PluginObserveCancelParams; result: PluginObserveCancelResult };
  "host.contributions.negotiate": {
    params: { readonly instanceId: PluginHostId; readonly handshake: ContributionHandshake };
    result: { readonly instanceId: PluginHostId; readonly negotiation: ContributionNegotiation };
  };
  "host.contributions.describe": {
    params: {
      readonly instanceId: PluginHostId;
      readonly expectedRegistryRevision: PluginHostRevision;
      readonly mutations: readonly ContributionMutation[];
    };
    result: ContributionRegistryResult;
  };
  "plugin.view.action": {
    params: PluginHostOccurrenceReference & {
      readonly invocationId: PluginHostId;
      readonly scope: PluginHostScope;
      readonly registrationId: PluginHostId;
      readonly expectedRevision: PluginHostRevision;
      readonly handler: PluginHostHandler;
      readonly remainingMs: number;
      readonly viewId: PluginHostId;
      readonly viewRevision: PluginHostRevision;
      readonly nodeId: PluginHostId;
      readonly value: PublicActionValue;
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly status: "completed" | "cancelled" | "failed";
      readonly output: PluginHostJson;
    };
  };
  "host.handshake": {
    params: {
      readonly protocols: readonly PluginHostProtocol[];
      readonly applicationVersion: PluginHostVersion;
      readonly package: PluginHostPackage;
      readonly requiredFeatures: readonly string[];
      readonly optionalFeatures: readonly string[];
      readonly limits: PluginHostLimits;
    };
    result: {
      readonly protocol: PluginHostProtocol;
      readonly hostVersion: PluginHostVersion;
      readonly instance: PluginHostInstance;
      readonly features: readonly PluginHostFeature[];
      readonly limits: PluginHostLimits;
      readonly grants: PluginHostGrants;
    };
  };
  "host.ready": {
    params:
      | { readonly instanceId: PluginHostId; readonly status: "ready" }
      | { readonly instanceId: PluginHostId; readonly status: "failed"; readonly reason: string };
    result: { readonly instanceId: PluginHostId; readonly status: "validated" | "rejected" };
  };
  "plugin.invoke": {
    params: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly occurrenceId?: PluginHostId;
      readonly scope: PluginHostScope;
      readonly handler: PluginHostHandler;
      readonly remainingMs: number;
      readonly input: PluginHostJson;
    };
    result:
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "completed";
          readonly output: PluginHostJson;
        }
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "cancelled";
          readonly effects: "none" | "known" | "unknown";
        }
      | {
          readonly instanceId: PluginHostId;
          readonly invocationId: PluginHostId;
          readonly status: "failed";
          readonly effects: "none" | "known" | "unknown";
          readonly reason: string;
          /** The handler finished and only its output was dropped, so nothing is left to reconcile. */
          readonly outputLost?: true;
        };
  };
  "plugin.cancel": {
    params: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly scope: PluginHostScope;
      readonly reason: "user" | "revoked" | "disabled" | "deadline";
    };
    result: {
      readonly instanceId: PluginHostId;
      readonly invocationId: PluginHostId;
      readonly status: "accepted" | "already-terminal";
    };
  };
  "plugin.ping": {
    params: { readonly instanceId: PluginHostId; readonly nonce: PluginHostId };
    result: {
      readonly instanceId: PluginHostId;
      readonly nonce: PluginHostId;
      readonly status: "alive";
    };
  };
  "plugin.shutdown": {
    params: {
      readonly instanceId: PluginHostId;
      readonly reason: "drained" | "failed" | "revoked";
    };
    result: { readonly instanceId: PluginHostId; readonly status: "accepted" };
  };
}
export type PluginHostMethod = keyof PluginHostMethodMap;
export type PluginHostRequest = {
  [M in PluginHostMethod]: {
    readonly jsonrpc: "2.0";
    readonly id: PluginHostId;
    readonly method: M;
    readonly params: PluginHostMethodMap[M]["params"];
  };
}[PluginHostMethod];
export type PluginHostSuccess<M extends PluginHostMethod = PluginHostMethod> = {
  readonly jsonrpc: "2.0";
  readonly id: PluginHostId;
  readonly result: PluginHostMethodMap[M]["result"];
};
export interface PluginHostFailure {
  readonly jsonrpc: "2.0";
  readonly id: PluginHostId | null;
  readonly error: PluginHostError;
}
export type PluginHostNotification =
  | {
      readonly jsonrpc: "2.0";
      /** A package's report on a job it registered; may arrive after the call that registered it. */
      readonly method: "plugin.job.update";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly jobId: PluginHostId;
        readonly status?: PluginHostJobStatus;
        readonly exitCode?: number | null;
        /** Output written since the last report. */
        readonly append?: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** The person stopped a job registered as stoppable. */
      readonly method: "plugin.job.stop";
      readonly params: { readonly instanceId: PluginHostId; readonly jobId: PluginHostId };
    }
  | {
      readonly jsonrpc: "2.0";
      /** Text written to a job registered with `takesInput`. */
      readonly method: "plugin.job.input";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly jobId: PluginHostId;
        readonly text: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "plugin.diagnostic";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly severity: "debug" | "info" | "warning" | "error";
        readonly code: PluginHostId;
        readonly message: string;
        readonly invocationId?: PluginHostId;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** The package asks the host to open its declared outbound connection; the host answers with `plugin.channel.event`. */
      readonly method: "plugin.channel.connect";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly url: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "plugin.channel.send";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly data: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "plugin.channel.close";
      readonly params: { readonly instanceId: PluginHostId; readonly channelId: PluginHostId };
    }
  | {
      readonly jsonrpc: "2.0";
      /** A message from a person on the channel; the host routes it by channel and sender or drops it. */
      readonly method: "plugin.channel.inbound";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly sender: string;
        readonly conversation: string;
        readonly text: string;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** A person's answer to an approval the host offered on the channel (`plugin.channel.approval`). */
      readonly method: "plugin.channel.answer";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly sender: string;
        readonly conversation: string;
        readonly approvalId: PluginHostId;
        readonly nonce: string;
        readonly decision: "approve" | "deny";
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** What the host's connection did: it opened, carried a text message from the far end, or ended. */
      readonly method: "plugin.channel.event";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly kind: "open" | "message" | "closed";
        readonly data?: string;
        /** For `closed`: the WebSocket close code the far end sent, when the connection gave one. */
        readonly code?: number;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** The reply to deliver to the conversation a routed message came from; effects use `occurrenceId` for `remainingMs`. */
      readonly method: "plugin.channel.reply";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly conversation: string;
        readonly text: string;
        readonly occurrenceId: PluginHostId;
        readonly remainingMs: number;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /** An approval to offer with Approve and Deny; the answer must quote `approvalId` and `nonce` before `expiresAt` (epoch ms). */
      readonly method: "plugin.channel.approval";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly conversation: string;
        readonly approvalId: PluginHostId;
        readonly nonce: string;
        readonly summary: string;
        readonly expiresAt: number;
        readonly occurrenceId: PluginHostId;
        readonly remainingMs: number;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      /**
       * The host wants the channel connected: the package opens its link (reading its secret and
       * calling its service through effects under `occurrenceId`) and sends `plugin.channel.connect`.
       */
      readonly method: "plugin.channel.wake";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly channelId: PluginHostId;
        readonly occurrenceId: PluginHostId;
        readonly remainingMs: number;
      };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "host.authority.changed";
      readonly params: { readonly instanceId: PluginHostId; readonly grants: PluginHostGrants };
    }
  | {
      readonly jsonrpc: "2.0";
      readonly method: "host.events.closed";
      readonly params: {
        readonly instanceId: PluginHostId;
        readonly subscriptionId: PluginHostId;
        readonly streamId: PluginHostId;
        readonly lastSequence: string;
        readonly reason: "overflow" | "revoked" | "disabled" | "deadline" | "disposed";
      };
    };
export type PluginHostEnvelope =
  | PluginHostRequest
  | PluginHostSuccess
  | PluginHostFailure
  | PluginHostNotification;

export type PluginHostDecodeContext = {
  readonly direction: "plugin-to-host" | "host-to-plugin";
  readonly responseMethod?: PluginHostMethod | undefined;
  readonly limits?: PluginHostLimits | undefined;
  readonly protocol?: PluginHostProtocol | undefined;
  readonly features?: readonly PluginHostFeature[] | undefined;
  readonly contributionMode?: ContributionMode | undefined;
  readonly responseParams?: PluginHostMethodMap[PluginHostMethod]["params"] | undefined;
  readonly responseId?: PluginHostId | undefined;
};
