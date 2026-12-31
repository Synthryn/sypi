import type {
  ContributionDescriptor,
  ContributionFeature,
  ContributionMode,
} from "../../protocol/src/plugin-contribution-contract.ts";
import type { PluginObserverInput } from "../../protocol/src/plugin-hooks-contract.ts";
import { contributionFeatureForKind } from "../../protocol/src/plugin-contribution-validation.ts";
import { decodePluginHostFrame } from "../../protocol/src/plugin-host-codec.ts";
import type {
  PluginHostFeature,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethod,
  PluginHostMethodMap,
  PluginHostRequest,
  PluginHostScope,
} from "../../protocol/src/plugin-host-contract.ts";
import type { PublicNode } from "../../protocol/src/public-session-nodes.ts";
import { viewPublisher } from "./define-view.ts";
import { trackEffects, type HostRequest } from "./effects.ts";
import { hostFrameId, hostSender } from "./send.ts";
import { Pending } from "./pending.ts";

/** What a plugin gets from `definePlugin` once it is registered. */
export interface PluginContext {
  readonly instance: PluginHostInstance;
  /** Asks the host. Effects run through it decide what a failed call reports. */
  readonly request: HostRequest;
  /** Writes the error to stderr and reports it to the host. */
  readonly diagnostic: (error: unknown) => void;
}

/** One admitted call of a declared tool or command. */
export interface PluginCall extends PluginContext {
  readonly occurrenceId: string;
  readonly handlerId: string;
  readonly input: PluginHostJson;
  /** Aborts when the host cancels the call or shuts the plugin down. */
  readonly signal: AbortSignal;
  /** The session, run and profile the call was admitted for. */
  readonly scope: PluginHostScope;
  /**
   * Draws a declared `view` for this call's session. Needs the `presentation.publish` permission.
   * `fallback` is the text shown where the tree cannot be drawn.
   */
  readonly publish: (contributionId: string, root: PublicNode, fallback: string) => Promise<void>;
}

/** One observed event, for the `observer` and `session-event` declarations. */
export interface PluginObservation extends PluginContext {
  readonly occurrenceId: string;
  readonly event: PluginObserverInput;
}

/** EXPERIMENTAL: the shape of this object may change in any release. */
export interface PluginDefinition {
  /** Short name: request ids, the diagnostic code and start-up errors carry it. */
  readonly name: string;
  readonly declarations: readonly ContributionDescriptor[];
  /** Runs once the declarations are registered, before the first event subscription. */
  start?(context: PluginContext): void | Promise<void>;
  /** Answers one admitted call with its output; throwing fails the call. */
  invoke?(call: PluginCall): PluginHostJson | Promise<PluginHostJson>;
  /** Handles one event; every `observer` and `session-event` declaration is subscribed for it. */
  observe?(observation: PluginObservation): void | Promise<void>;
  /** Releases what the plugin holds. The process exits once it settles; SyPi ends it after half a second. */
  stop?(): void | Promise<void>;
}

type Frame<M extends PluginHostRequest["method"]> = Extract<PluginHostRequest, { method: M }>;

/** The largest frame the host may send before the plugin gives up on the stream. */
const FRAME_BYTES = 65_536;
const LIMITS = { frameBytes: FRAME_BYTES, nesting: 16, collectionEntries: 128 };
const PROTOCOL = { major: 1, minor: 1 };
/** How long a plugin's own cleanup may take: under the half second after which SyPi ends it. */
const STOP_MS = 400;

/** Whether `observe` handles the events of a declaration. */
const observed = ({ kind }: ContributionDescriptor): boolean =>
  kind === "observer" || kind === "session-event";

/**
 * EXPERIMENTAL. Runs this process as one SyPi plugin: the handshake, the declarations, the frame
 * loop, pings, cancel and shutdown. Call it once, from the plugin's entry file.
 */
export function definePlugin(plugin: PluginDefinition): void {
  const observes = plugin.declarations.some(observed);
  const draws = plugin.declarations.some(
    (declaration) => declaration.kind === "view" || declaration.kind === "component",
  );
  const hostFeatures: readonly PluginHostFeature[] = [
    "host.supervision.v1",
    "host.effects.v1",
    "host.contributions.v1",
    "host.configuration.v1",
    ...(observes ? (["host.observation.v1"] as const) : []),
  ];
  // The host refuses a declaration whose family was not negotiated.
  const contributionFeatures: readonly ContributionFeature[] = [
    ...new Set<ContributionFeature>([
      "contribution.registry.v1",
      ...(observes || draws ? (["contribution.portable.v1"] as const) : []),
      ...(observes ? (["contribution.hooks.v1"] as const) : []),
      ...plugin.declarations.flatMap(({ kind }) => contributionFeatureForKind(kind) ?? []),
    ]),
  ];
  const running = new Map<string, AbortController>();
  const cancelled = new Set<string>();
  const send = hostSender((line) => process.stdout.write(line));
  const pending = new Pending(send);
  let serial = 0;
  let instanceId: string | undefined;
  let contributionMode: ContributionMode | undefined;
  const request = <M extends PluginHostMethod>(
    method: M,
    params: PluginHostMethodMap[M]["params"],
  ) => pending.call(`p:${plugin.name}-${++serial}`, method, params, 10_000);
  const tracker = trackEffects(request);
  const diagnostic = (error: unknown): void => {
    const message = String(error).slice(0, 1024);
    process.stderr.write(`${message}\n`);
    if (instanceId)
      send({
        jsonrpc: "2.0",
        method: "plugin.diagnostic",
        params: { instanceId, severity: "error", code: `${plugin.name}-failed`, message },
      });
  };

  const register = async (): Promise<PluginContext> => {
    const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
    const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
    if (!pkg || !revision)
      throw new Error(`Missing trusted ${plugin.name} bootstrap identity/registry revision`);
    const handshake = await request("host.handshake", {
      protocols: [PROTOCOL],
      applicationVersion: { major: 0, minor: 1, patch: 0 },
      package: pkg,
      requiredFeatures: [...hostFeatures],
      optionalFeatures: [],
      limits: { ...LIMITS, identifierBytes: 256 },
    });
    instanceId = handshake.instance.instanceId;
    await request("host.ready", { instanceId, status: "ready" });
    const negotiated = await request("host.contributions.negotiate", {
      instanceId,
      handshake: {
        protocols: [PROTOCOL],
        requiredFeatures: contributionFeatures,
        optionalFeatures: [],
        requiredInteractions: [
          ...new Set([
            ...(observes ? (["text"] as const) : []),
            ...plugin.declarations.flatMap((declaration) =>
              declaration.kind === "view" || declaration.kind === "component"
                ? declaration.requiredInteractions
                : [],
            ),
          ]),
        ],
        optionalInteractions: [],
        limits: { ...LIMITS, queueEvents: 32 },
      },
    });
    if (negotiated.negotiation.status !== "selected")
      throw new Error(negotiated.negotiation.reason);
    contributionMode = negotiated.negotiation.mode;
    const described = await request("host.contributions.describe", {
      instanceId,
      expectedRegistryRevision: revision,
      mutations: plugin.declarations.map((descriptor) => ({
        kind: "add",
        // The host wants it said that a view has nothing to press.
        descriptor:
          descriptor.kind === "view" ? { actionHandler: null, ...descriptor } : descriptor,
      })),
    });
    if (described.status !== "described") throw new Error(described.reason);
    for (const [index, declaration] of plugin.declarations.entries()) {
      const registration = described.results[index];
      if (declaration.kind === "view" && registration) views.add(declaration, registration);
    }
    const context = { instance: handshake.instance, request: tracker.request, diagnostic };
    await plugin.start?.(context);
    if (plugin.observe)
      for (const [index, declaration] of plugin.declarations.entries()) {
        if (!observed(declaration)) continue;
        const registration = described.results[index];
        if (!registration) throw new Error(`Missing registration ${declaration.contributionId}`);
        await request("host.events.subscribe", {
          instanceId,
          registrationId: registration.registrationId,
          expectedRevision: registration.revision,
          remainingMs: 30_000,
        });
      }
    return context;
  };
  const views = viewPublisher(tracker.request);
  let registered: Promise<PluginContext>;

  const invoke = async (frame: Frame<"plugin.invoke">): Promise<void> => {
    const params = frame.params;
    const { instanceId: instance, invocationId, occurrenceId } = params;
    const controller = new AbortController();
    running.set(invocationId, controller);
    try {
      const context = await registered;
      if (!occurrenceId) throw new Error("Missing admitted occurrence");
      const handlerId = params.handler.id;
      const declared = plugin.declarations.some(
        (declaration) => "handler" in declaration && declaration.handler.id === handlerId,
      );
      if (!declared || !plugin.invoke) throw new Error("Unknown handler");
      const output = await plugin.invoke({
        ...context,
        occurrenceId,
        handlerId,
        input: params.input,
        signal: controller.signal,
        scope: params.scope,
        publish: (contributionId, root, fallback) =>
          views.publish(
            context.instance,
            occurrenceId,
            params.scope,
            contributionId,
            root,
            fallback,
          ),
      });
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: instance, invocationId, status: "completed", output },
      });
    } catch (error) {
      diagnostic(error);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: instance,
          invocationId,
          status: "failed",
          effects: tracker.effects(occurrenceId),
          reason: String(error).slice(0, 1024),
        },
      });
    } finally {
      tracker.finish(occurrenceId);
      running.delete(invocationId);
    }
  };

  const observe = async (frame: Frame<"plugin.observe">): Promise<void> => {
    const { instanceId: instance, observationId, occurrenceId, event } = frame.params;
    const reply = (result: { status: "observed" } | { status: "failed"; reason: string }) =>
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: instance, observationId, ...result },
      });
    try {
      const context = await registered;
      if (!occurrenceId) throw new Error("Missing admitted occurrence");
      if (!cancelled.delete(observationId))
        await plugin.observe?.({ ...context, occurrenceId, event });
      reply({ status: "observed" });
    } catch (error) {
      diagnostic(error);
      reply({ status: "failed", reason: String(error).slice(0, 1024) });
    } finally {
      tracker.finish(occurrenceId);
    }
  };

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    // The host may be gone, so nobody else would end a plugin whose cleanup hangs.
    setTimeout(() => process.exit(0), STOP_MS).unref();
    void (async () => plugin.stop?.())()
      .catch(diagnostic)
      .finally(() => process.exit(0));
  };

  const accept = (frame: PluginHostRequest): void => {
    if (frame.method === "plugin.invoke") void invoke(frame).catch(diagnostic);
    else if (frame.method === "plugin.observe") void observe(frame).catch(diagnostic);
    else if (frame.method === "plugin.ping")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: frame.params.instanceId,
          nonce: frame.params.nonce,
          status: "alive",
        },
      });
    else if (frame.method === "plugin.shutdown") {
      for (const controller of running.values()) controller.abort();
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, status: "accepted" },
      });
      stop();
    } else if (frame.method === "plugin.cancel") {
      const { instanceId: instance, invocationId } = frame.params;
      running.get(invocationId)?.abort();
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: instance, invocationId, status: "accepted" },
      });
    } else if (frame.method === "plugin.observe.cancel") {
      const { instanceId: instance, observationId } = frame.params;
      cancelled.add(observationId);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: instance, observationId, status: "accepted" },
      });
    }
  };

  let buffered: number[] = [];
  process.stdin.on("data", (bytes: Buffer) => {
    try {
      for (const byte of bytes) {
        buffered.push(byte);
        if (buffered.length > FRAME_BYTES) throw new Error("Host frame overflow");
        if (byte !== 10) continue;
        const encoded = Uint8Array.from(buffered);
        buffered = [];
        const probeId = hostFrameId(encoded);
        const frame = decodePluginHostFrame(encoded, {
          direction: "host-to-plugin",
          responseMethod: pending.method(probeId),
          protocol: PROTOCOL,
          features: [...hostFeatures],
          contributionMode,
        });
        if ("method" in frame) {
          if ("id" in frame) accept(frame);
        } else {
          const outcome =
            "error" in frame ? { error: frame.error.message } : { result: frame.result };
          if (!pending.settle(probeId, outcome)) throw new Error("Unsolicited host response");
        }
      }
    } catch (error) {
      diagnostic(error);
      process.exit(2);
    }
  });
  process.stdin.on("end", stop);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  registered = register();
  void registered.catch((error: unknown) => {
    diagnostic(error);
    process.exit(2);
  });
}
