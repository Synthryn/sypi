import type { ApprovalConsentTarget, GrantEnforcement } from "../service/grants.ts";
import { restrictGrants, unattendedRunGrants } from "../service/unattended-grants.ts";
import type { GrantSelector } from "../permissions/grants.ts";
import type {
  PluginHostJson,
  PluginHostEffectSpec,
  PluginHostInstance,
} from "../../../protocol/src/plugin-host-contract.ts";
import {
  type EffectAuthority,
  type EffectBackendContext,
  EffectRefusal,
  consentEffect,
  PluginEffectLedger,
  type EffectBackend,
  PrivateEffectState,
} from "./effects.ts";
import {
  openableUrl,
  type PluginHostServices,
  type PluginJobRegistry,
  type SecretLookup,
  createSessionHandoffBackend,
  createUrlOpenBackend,
  createDialogBackend,
  createJobBackend,
  createSecretBackend,
} from "./host-services.ts";
import { randomUUID, createHash } from "node:crypto";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PluginPresentationBackend } from "./dispatch-presentation.ts";
import type { PrivateNetworkDestinations } from "./backends/destinations.ts";
import type { NetworkCredentialResolver } from "./backends/network.ts";
import type { PluginTurnBackend } from "./turn-service.ts";
import type { NestedToolBackend } from "./nested-tools.ts";
import type { PluginChildBackend } from "./child-service.ts";
import type { PluginGenerationRegistry } from "./generations.ts";
import type { InstallReceiptStore } from "./install-receipts.ts";
import { createDesktopBackend } from "./backends/desktop.ts";
import { createCommandBackend } from "./backends/command.ts";
import { pluginDataFolder } from "./host-values.ts";
import { commandSafety } from "../sessions/command-policy.ts";
import { PUBLIC_WEB_DESTINATION, publicWebUrl } from "./backends/public-web.ts";
import { createOpenBackend, createWriteBackend } from "./backends/workspace-files.ts";
import { createSessionReadBackend } from "./session-reads.ts";
import { createSessionCompactBackend, createSessionNameBackend } from "./session-control.ts";
import { createBackgroundModelBackend } from "./background-model.ts";
import { performance } from "node:perf_hooks";

export interface PluginConsentTarget extends ApprovalConsentTarget {
  target: {
    approvalId: string;
    binding: string;
    execution: ApprovalConsentTarget["execution"];
    occurrenceId: string;
    actionId: string;
    actionRevision: string;
    operation: string;
    selector: Extract<GrantSelector, { family: "plugin" }>;
  };
}

interface ToolConsentEffect {
  readonly kind: "tool.invoke";
  readonly toolId: string;
  readonly revision: string;
  readonly description: string;
  readonly arguments: PluginHostJson;
  /** A saved grant is never matched and none can be made. */
  readonly everyCall?: true;
}
/** Set only when a person answered "no"; other refusals keep the bare "not-authorized". */
const DENIED_BY_PERSON = "denied-by-person";
const deniedByPerson = new WeakSet<object>();
export const markDeniedByPerson = (context: object) => void deniedByPerson.add(context);

/** Selectors describe future authority; the binding also fixes the exact single-use effect. */
export function pluginConsentPreparation(
  grants: GrantEnforcement,
  request: (
    target: PluginConsentTarget,
    context: Parameters<NonNullable<EffectAuthority["prepare"]>>[1],
  ) => Promise<boolean>,
  networkDestination?: (id: string, revision: string) => string,
  /** The text the approval dock shows for an effect, when it is more than the effect itself. */
  describe?: (
    effect: PluginHostEffectSpec | ToolConsentEffect,
    context: EffectBackendContext,
  ) => string | undefined,
): (
  effect: PluginHostEffectSpec | ToolConsentEffect,
  context: EffectBackendContext,
  epoch: number,
  preview?: () => Promise<string | undefined>,
) => Promise<{ epoch: number; current(): boolean; revalidate(): Promise<boolean> }> {
  return async (effect, context, epoch, preview) => {
    const { occurrence } = context;
    // A pre-approved unattended run's effects see only its listed grants and are never put to a person.
    const listed = occurrence.runId ? unattendedRunGrants(occurrence.runId) : undefined;
    const enforced = listed ? restrictGrants(grants, listed) : grants;
    const profileId = occurrence.instance.profileId;
    const snapshot = await grants.capture(profileId);
    if (snapshot.epoch !== epoch || context.signal.aborted)
      throw new EffectRefusal("not-authorized");
    const execution = {
      profileId,
      runId: occurrence.runId,
      generation: occurrence.instance.generation,
      configRevision: occurrence.configRevision ?? occurrence.instance.configRevision,
    };
    // Refused here, before anyone is asked, when the request could not be sent anyway.
    const webUrl =
      effect.kind === "network.request" && effect.destinationId === PUBLIC_WEB_DESTINATION
        ? publicWebUrl(effect)
        : undefined;
    const selector: PluginConsentTarget["target"]["selector"] = {
      family: "plugin",
      origin: occurrence.instance.package.origin,
      packageId: occurrence.instance.package.id,
      digest: occurrence.instance.package.digest,
      capability: effect.kind === "state.compare-exchange" ? "state.write" : effect.kind,
      namespace: occurrence.instance.stateNamespace,
      targetId:
        effect.kind === "tool.invoke"
          ? effect.toolId
          : "key" in effect
            ? effect.key
            : effect.kind === "presentation.publish"
              ? effect.registrationId
              : effect.kind === "workspace.write"
                ? effect.path
                : effect.kind === "command.prepare"
                  ? createHash("sha256")
                      .update(JSON.stringify([effect.argv, effect.cwd]))
                      .digest("hex")
                  : effect.kind === "url.open"
                    ? openableUrl(effect.url).origin
                    : effect.kind,
      // Public-web consent covers one exact origin, never the class as a whole.
      destinationId:
        webUrl?.origin ?? (effect.kind === "network.request" ? effect.destinationId : "none"),
      revision:
        effect.kind === "tool.invoke"
          ? effect.revision
          : effect.kind === "network.request"
            ? `${effect.destinationRevision}:${effect.method}`
            : effect.kind === "presentation.publish"
              ? effect.expectedRevision
              : occurrence.instance.package.digest,
    };
    // The person's `ask` rules and the critical-command rule outrank every remembered answer.
    const critical =
      effect.kind === "command.prepare"
        ? commandSafety({
            executable: effect.argv[0] ?? "",
            argv: effect.argv.slice(1),
            cwd: effect.cwd,
          }).critical
        : undefined;
    let claim =
      occurrence.permissionMode === "declared" &&
      effect.kind !== "tool.invoke" &&
      !consentEffect(effect)
        ? enforced.snapshotClaim(profileId, snapshot)
        : (effect.kind === "tool.invoke" && effect.everyCall) || critical !== undefined
          ? undefined
          : enforced.match(profileId, snapshot, selector);
    if (!claim) {
      // Asked for only when a person will see the card; it is never part of what is granted.
      const said = listed || !preview ? undefined : await preview();
      const approvalId = randomUUID();
      const binding = createHash("sha256")
        .update(
          JSON.stringify([
            execution,
            context.occurrenceId,
            context.actionId,
            context.actionRevision,
            effect,
          ]),
        )
        .digest("hex");
      const target: PluginConsentTarget = {
        approvalId,
        ...(occurrence.operationId ? { operationId: occurrence.operationId } : {}),
        execution,
        selectors: [selector],
        ...(effect.kind === "tool.invoke" && effect.everyCall
          ? {
              persistentUnavailableReason:
                "This tool asks for approval on every call; no session or saved grant can cover it.",
            }
          : critical !== undefined
            ? {
                persistentUnavailableReason: `This command ${critical}, so it asks every time; no session or saved grant can cover it.`,
              }
            : {}),
        ...(webUrl
          ? { networkDestination: `${webUrl.origin} (public web, GET, no credentials)` }
          : effect.kind === "network.request" && networkDestination
            ? {
                networkDestination: networkDestination(
                  effect.destinationId,
                  effect.destinationRevision,
                ),
              }
            : {}),
        target: {
          approvalId,
          binding,
          execution,
          occurrenceId: context.occurrenceId,
          actionId: context.actionId,
          actionRevision: context.actionRevision,
          operation: webUrl
            ? `Read ${webUrl.href}\nAllowing for the session or always covers every address on ${webUrl.origin}; the whole address is sent to that site.`
            : critical !== undefined
              ? // The client answers from its own memory unless the request says that it may not.
                JSON.stringify({
                  kind: effect.kind,
                  command: describe?.(effect, context) ?? JSON.stringify(effect),
                  critical,
                  everyCall: true,
                })
              : (describe?.(effect, context) ??
                JSON.stringify(said === undefined ? effect : { ...effect, preview: said })),
          selector,
        },
      };
      if (listed || !(await request(target, context)))
        throw new EffectRefusal(
          "not-authorized",
          !listed && deniedByPerson.has(context) && !context.signal.aborted
            ? DENIED_BY_PERSON
            : "not-authorized",
        );
      claim = await enforced.approved(profileId, snapshot, approvalId, execution, binding);
    }
    let fresh = await grants.capture(profileId);
    if (!claim?.current() || context.signal.aborted) throw new EffectRefusal("not-authorized");
    return {
      get epoch() {
        return fresh.epoch;
      },
      current: claim.current,
      revalidate: async () => {
        if (
          occurrence.operationId === null ||
          !(await claim.revalidate(execution, occurrence.operationId))
        )
          return false;
        fresh = await grants.capture(profileId);
        return claim.current() && !context.signal.aborted;
      },
    };
  };
}

/** Catches an effect admitted just before offline mode came on. */
function refusedOffline(
  backend: EffectBackend,
  offline: (() => boolean) | undefined,
): EffectBackend {
  return offline
    ? {
        capMs: backend.capMs,
        prepare: (effect, context) => {
          if (offline()) throw new EffectRefusal("unavailable", "offline mode is on");
          return backend.prepare(effect, context);
        },
      }
    : backend;
}

export async function createPluginEffectLedger(input: {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  readonly authority: EffectAuthority;
  readonly mode: ContributionMode;
  readonly presentation: PluginPresentationBackend;
  readonly destinations: PrivateNetworkDestinations;
  readonly credentials: NetworkCredentialResolver;
  readonly offline?: () => boolean;
  readonly turns?: PluginTurnBackend;
  readonly nested?: NestedToolBackend;
  readonly children?: PluginChildBackend;
  readonly generations?: PluginGenerationRegistry;
  /** Absent: no package is confined, so each command is wrapped by itself. */
  readonly installs?: Pick<InstallReceiptStore, "isOfficial">;
  readonly installedTools?: (instance: PluginHostInstance) => readonly string[];
  /** Absent or unknown is `workspaceDirectory`. */
  readonly workspaceRoot?: (instanceId: string) => string | undefined;
  readonly host?: {
    readonly services: PluginHostServices;
    readonly jobs: PluginJobRegistry | undefined;
    readonly secrets: SecretLookup;
    readonly responseBytes?: (origin: string, packageId: string) => number | undefined;
  };
}): Promise<PluginEffectLedger> {
  const scrubbed = (backend: EffectBackend): EffectBackend => {
    const scrubber = input.host?.secrets.scrubber;
    return scrubber
      ? {
          capMs: backend.capMs,
          prepare: (effect, context) => {
            const { package: pkg } = context.occurrence.instance;
            return backend.prepare(scrubber.scrub(pkg.origin, pkg.id, effect), context);
          },
        }
      : backend;
  };
  // Imported lazily: Node's HTTP module initializes its web stack, which startup does not need.
  const { NetworkRequestBackend } = await import("./backends/network.ts");
  // One backend per folder root; state stays per profile, not per folder.
  const perFolder = (make: (root: string) => EffectBackend): EffectBackend => {
    const made = new Map<string, EffectBackend>();
    const backendFor = (context: EffectBackendContext) => {
      const root =
        input.workspaceRoot?.(context.occurrence.instance.instanceId) ?? input.workspaceDirectory;
      let backend = made.get(root);
      if (!backend) made.set(root, (backend = make(root)));
      return backend;
    };
    return {
      capMs: make(input.workspaceDirectory).capMs,
      prepare: (effect, context) => backendFor(context).prepare(effect, context),
    };
  };
  const state = new PrivateEffectState(
    input.stateDirectory,
    input.workspaceDirectory,
    undefined,
    input.generations,
  );
  const ledger = new PluginEffectLedger(
    input.authority,
    {
      "state.read": state,
      "state.compare-exchange": state,
      "desktop.submit": scrubbed(createDesktopBackend()),
      "workspace.open": perFolder((root) => createOpenBackend(root, input.host?.services ?? {})),
      "url.open": createUrlOpenBackend(input.host?.services ?? {}),
      "command.prepare": perFolder((root) =>
        createCommandBackend(
          root,
          (owner) => pluginDataFolder(input.stateDirectory, owner),
          input.installs,
        ),
      ),
      "session.handoff": createSessionHandoffBackend(input.host?.services ?? {}),
      "dialog.ask": createDialogBackend(input.host?.services ?? {}),
      "workspace.write": perFolder(createWriteBackend),
      ...(input.host?.jobs ? { "job.register": createJobBackend(input.host.jobs) } : {}),
      ...(input.host?.services.secrets
        ? { "secret.read": createSecretBackend(input.host.services.secrets, input.host.secrets) }
        : {}),
      "network.request": refusedOffline(
        perFolder(
          (root) =>
            new NetworkRequestBackend(
              input.destinations,
              input.credentials,
              undefined,
              root,
              input.host?.responseBytes,
            ),
        ),
        input.offline,
      ),
      "presentation.publish": scrubbed(input.presentation),
      ...(input.host?.services.background
        ? {
            "model.background": refusedOffline(
              createBackgroundModelBackend(input.host.services.background),
              input.offline,
            ),
          }
        : {}),
      ...(input.host?.services.sessionControl
        ? {
            "session.compact": createSessionCompactBackend(input.host.services.sessionControl),
            "session.name": createSessionNameBackend(input.host.services.sessionControl),
          }
        : {}),
      ...(input.host?.services.sessions
        ? { "session.read": createSessionReadBackend(input.host.services.sessions) }
        : {}),
      ...(input.turns
        ? {
            "model.request": input.turns,
            "tool.call": input.turns,
            "model.submit": input.turns,
            "original.read": input.turns,
          }
        : {}),
      ...(input.nested ? { "tool.catalog": input.nested, "tool.nested": input.nested } : {}),
      ...(input.children
        ? {
            "child.delegate": input.children,
            "child.roles": input.children,
            "child.start": input.children,
            "child.status": input.children,
            "child.await": input.children,
            "child.cancel": input.children,
            "child.worktree": input.children,
            "child.handoff": input.children,
            "child.message": input.children,
            "child.revive": input.children,
          }
        : {}),
    },
    () => performance.now(),
    input.mode,
  );
  ledger.installedTools = input.installedTools;
  ledger.offline = input.offline;
  return ledger;
}
