import {
  type ToolSchema,
  type PluginLoopDescriptor,
  type PluginModelDeclaration,
} from "./plugin-customization-contract.ts";
import {
  type PluginHostHandler,
  type PluginHostId,
  type PluginHostRevision,
} from "./plugin-host-contract.ts";
import { type PluginTransformPhase, type PluginObserverPhase } from "./plugin-hooks-contract.ts";
import {
  type PublicClientInteraction,
  type PublicClientNode,
  type PublicRichView,
} from "./public-session-nodes.ts";

export type ContributionFeature =
  | "contribution.registry.v1"
  | "contribution.portable.v1"
  | "contribution.observers.v1"
  | "contribution.hooks.v1"
  | "contribution.metadata.v1"
  | "contribution.workflow-reviewer.v1"
  | "contribution.ui-composition.v1";
export type ContributionInteraction = PublicClientInteraction;
export interface ContributionVersion {
  readonly major: 1;
  readonly minor: 0 | 1;
}
export interface ContributionLimits {
  readonly frameBytes: number;
  readonly nesting: number;
  readonly collectionEntries: number;
  readonly queueEvents: number;
}
export interface ContributionMode {
  readonly protocol: ContributionVersion;
  readonly features: readonly ContributionFeature[];
  readonly interactions: readonly ContributionInteraction[];
  readonly limits: ContributionLimits;
}
export const portableContributionMode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: [
    "contribution.registry.v1",
    "contribution.portable.v1",
    "contribution.ui-composition.v1",
    "contribution.observers.v1",
    "contribution.hooks.v1",
    "contribution.metadata.v1",
  ],
  interactions: [
    "text",
    "group",
    "choice",
    "input",
    "button",
    "diff",
    "table",
    "code",
    "image",
    "progress",
    "badges",
  ],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
export interface ContributionHandshake {
  readonly protocols: readonly { readonly major: number; readonly minor: number }[];
  readonly requiredFeatures: readonly ContributionFeature[];
  readonly optionalFeatures: readonly ContributionFeature[];
  readonly requiredInteractions: readonly ContributionInteraction[];
  readonly optionalInteractions: readonly ContributionInteraction[];
  readonly limits: ContributionLimits;
}
export type ContributionFailure =
  | "invalid-descriptor"
  | "unsupported-version"
  | "unsupported-required-feature"
  | "unsupported-required-interaction"
  | "unsupported-family"
  | "limit-exceeded";
export type ContributionNegotiation =
  | { readonly status: "selected"; readonly mode: ContributionMode }
  | { readonly status: "rejected"; readonly reason: ContributionFailure };
export interface ContributionPlacement {
  readonly surface:
    | "command-palette"
    | "session-panel"
    | "running-work"
    | "composer-ghost"
    | "composer-words"
    | "notification";
  readonly position: number;
}
export interface ContributionUIPlacement {
  readonly slot: "top" | "bottom" | "left" | "right" | "main-replacement";
  readonly position: number;
}
export interface ContributionReference {
  readonly registrationId: PluginHostId;
  readonly expectedRevision: PluginHostRevision;
}
export interface ContributionFallback {
  readonly kind: "text";
  readonly text: string;
}
export type ContributionConfigType =
  | { readonly kind: "boolean" }
  | { readonly kind: "integer"; readonly min: number; readonly max: number }
  | { readonly kind: "text"; readonly maxBytes: number }
  | { readonly kind: "enum"; readonly options: readonly string[] };
export type ContributionConfigValue = boolean | number | string;
export interface ContributionConfigField {
  readonly key: PluginHostId;
  readonly label: string;
  readonly type: ContributionConfigType;
  readonly default:
    | { readonly kind: "none" }
    | { readonly kind: "value"; readonly value: ContributionConfigValue };
}
type NamedContribution = { readonly contributionId: PluginHostId };
export type ContributionDescriptor = NamedContribution &
  (
    | PluginLoopDescriptor
    | {
        readonly kind: "command";
        readonly name: string;
        readonly description: string;
        /** Filled from the reviewed manifest; see `PluginManifestCommand`. */
        readonly icon?: string;
        readonly aliases?: readonly string[];
        readonly handler: PluginHostHandler;
        readonly placement: ContributionPlacement;
      }
    | {
        readonly kind: "tool";
        readonly description: string;
        readonly handler: PluginHostHandler;
        /** Says what a call would do, for its approval card. It gets no host effects but its settings. */
        readonly preview?: PluginHostHandler;
        readonly inputSchemaRevision: PluginHostRevision;
        readonly outputSchemaRevision: PluginHostRevision;
        readonly inputSchema: ToolSchema;
        readonly outputSchema: ToolSchema;
        /** `everyCall`: each call is approved on its own; no session or saved grant covers a later one. */
        readonly consent: {
          readonly family: "plugin";
          readonly capability: "tool.invoke";
          readonly everyCall?: true;
          /** Declared by the package: the tool changes nothing outside its own state (plan mode lets it run). */
          readonly readOnly?: true;
        };
      }
    | {
        readonly kind: "notification";
        readonly severity: "info" | "warning" | "error";
        readonly fallback: ContributionFallback;
      }
    | {
        readonly kind: "view";
        readonly viewId: PluginHostId;
        readonly placement: ContributionPlacement;
        readonly requiredInteractions: readonly ContributionInteraction[];
        readonly fallback: ContributionFallback;
        readonly root: PublicClientNode;
        readonly rich?: PublicRichView;
        readonly actionHandler?: PluginHostHandler | null;
        /**
         * A `running-work` view only: one of the package's OWN command names (`COMMAND_NAME`, never
         * dotted) the host runs when the person presses its status segment.
         */
        readonly pressCommand?: string;
      }
    | {
        readonly kind: "component";
        readonly placement: ContributionUIPlacement;
        readonly requiredInteractions: readonly ContributionInteraction[];
        readonly fallback: ContributionFallback;
        readonly root: PublicClientNode;
      }
    | {
        readonly kind: "observer";
        readonly phase: PluginObserverPhase;
        readonly handler: PluginHostHandler;
        /** `message.committed` only: the observer asks to be given the committed text. */
        readonly includeText?: true;
      }
    | {
        readonly kind: "transforming-hook";
        readonly phase: PluginTransformPhase;
        readonly handler: PluginHostHandler;
        /**
         * `message.before_request` only: the hook is given every text of the request, tool results
         * included, in bounded pieces, and may rewrite them for that request alone.
         */
        readonly includeResults?: true;
      }
    | {
        readonly kind: "controller";
        readonly phase: "run.before_settle" | "stream.watch";
        readonly handler: PluginHostHandler;
      }
    | {
        readonly kind: "provider";
        readonly label: string;
        readonly family:
          | "responses"
          | "messages"
          | "generate-content"
          | "chat-completions"
          | "bedrock-converse";
        readonly capabilities: readonly {
          readonly name: "text-input" | "text-output" | "tool-calls" | "streaming" | "cancellation";
          readonly status: "claimed" | "unknown";
        }[];
        readonly adapterContract: "provider.normalized.v1";
        readonly prepare: PluginHostHandler;
        readonly complete: PluginHostHandler;
        readonly models: readonly PluginModelDeclaration[];
      }
    | { readonly kind: "configuration"; readonly fields: readonly ContributionConfigField[] }
    | {
        readonly kind: "session-event";
        readonly phase:
          | "session.opened"
          | "session.attached"
          | "session.detached"
          | "session.closed"
          | "session.deleted";
        readonly handler: PluginHostHandler;
      }
    | {
        readonly kind: "workflow";
        readonly label: string;
        readonly route: ContributionReference & { readonly kind: "run-controller" };
      }
    | {
        readonly kind: "reviewer";
        readonly label: string;
        readonly target: "command-review";
        readonly adapterContract: PluginHostRevision;
        readonly supportedCriteria: readonly ["maximum-risk"];
      }
    | {
        readonly kind: "layout";
        readonly placement: ContributionUIPlacement;
        readonly style: { readonly direction: "row" | "column"; readonly gap: number };
        readonly components: readonly PluginHostId[];
        readonly fallback: ContributionFallback;
      }
    | {
        readonly kind: "navigation";
        readonly placement: ContributionUIPlacement;
        readonly label: string;
        readonly target: ContributionReference;
        readonly fallback: ContributionFallback;
      }
  );
export type ContributionMutation =
  | { readonly kind: "add"; readonly descriptor: ContributionDescriptor }
  | {
      readonly kind: "replace";
      readonly registrationId: string;
      readonly expectedRevision: string;
      readonly descriptor: ContributionDescriptor;
    }
  | {
      readonly kind: "move";
      readonly registrationId: string;
      readonly expectedRevision: string;
      readonly placement: ContributionPlacement | ContributionUIPlacement;
    }
  | {
      readonly kind: "remove" | "dispose";
      readonly registrationId: string;
      readonly expectedRevision: string;
    };
export interface ContributionMutationResult {
  readonly kind: "added" | "replaced" | "moved" | "removed" | "disposed" | "unchanged";
  readonly registrationId: string;
  readonly revision: string;
  readonly state: "described" | "eligible" | "draining" | "detached" | "disposed";
}
export type ContributionRegistryError =
  | "revision-conflict"
  | "identity-conflict"
  | "unknown-registration"
  | "stale-generation"
  | "not-authorized"
  | "undeclared-contribution"
  | "unsupported-family"
  | "limit-exceeded"
  | "already-disposed"
  | "invalid-descriptor";
export type ContributionRegistryResult =
  | {
      readonly status: "described";
      readonly registryRevision: string;
      readonly results: readonly ContributionMutationResult[];
    }
  | { readonly status: "rejected"; readonly reason: ContributionRegistryError };

export const features: readonly ContributionFeature[] = [
  "contribution.registry.v1",
  "contribution.portable.v1",
  "contribution.observers.v1",
  "contribution.hooks.v1",
  "contribution.metadata.v1",
  "contribution.workflow-reviewer.v1",
  "contribution.ui-composition.v1",
];
export const interactions: readonly ContributionInteraction[] = [
  "text",
  "group",
  "choice",
  "input",
  "button",
  "diff",
  "table",
  "code",
  "image",
  "progress",
  "badges",
];
