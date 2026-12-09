import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
  PluginHostEffectSpec,
  PluginHostId,
  PluginHostInstance,
  PluginHostJobRegister,
  PluginHostJobStatus,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { PluginSecretSetting } from "../../../protocol/src/schemas/plugin-manifest.ts";
import type { PluginSecrets } from "./backends/plugin-secrets.ts";
import { parseOpenableUrl } from "../../../protocol/src/open-url.ts";
import { EffectCancellation, EffectRefusal, type EffectBackend } from "./effects.ts";
import type { ChannelPorts } from "./channels.ts";
import type { BackgroundModelPorts } from "./background-model.ts";
import type { SessionReadPorts } from "./session-reads.ts";
import type { SessionControlPorts } from "./session-control.ts";

/** The session a package's call belongs to. */
export interface PluginSessionIdentity {
  readonly runtimeId: string;
  readonly historyId: string;
  readonly sessionId: string;
}

interface PluginJobUpdate {
  readonly status?: PluginHostJobStatus;
  readonly exitCode?: number | null;
  /** Output written since the last report. */
  readonly append?: string;
}

/** One job in the session's job table, as the host lets its package report on it. */
interface PluginJobHandle {
  report(update: PluginJobUpdate): void;
}

/** Adds a job to the session's table; `stop` is what the Jobs tray's stop reaches, absent when the job has none. */
type PluginJobStarter = (input: {
  readonly identity: PluginSessionIdentity;
  readonly packageId: string;
  readonly title: string;
  readonly stop: (() => void) | undefined;
  /** Sends text to the package's job; absent when the job takes no input. */
  readonly input?: ((text: string) => void) | undefined;
}) => PluginJobHandle | undefined;

/** What the application gives the plugin host: each is absent where the application has no such thing. */
export interface PluginHostServices {
  readonly jobs?: PluginJobStarter;
  /** Asks the attached clients to open a file in their editor pane; false when no client could. */
  readonly openFile?: (request: {
    readonly identity: PluginSessionIdentity;
    readonly path: string;
    readonly line?: number;
  }) => boolean;
  /** Asks the attached clients to open an address in the person's browser; false when no client could. */
  readonly openUrl?: (request: {
    readonly identity: PluginSessionIdentity;
    readonly url: string;
  }) => boolean;
  /** Asks the attached client to start a session handed off from this one, seeded with the note; false when no client could. */
  readonly handoff?: (request: {
    readonly identity: PluginSessionIdentity;
    readonly note: string;
  }) => boolean;
  /** Puts a dialog to the attached person in the session's question card; `cancelled` when `signal` aborts first. */
  readonly dialog?: (request: {
    readonly identity: PluginSessionIdentity;
    readonly origin: { readonly id: string; readonly origin: string };
    readonly spec: PluginHostDialogAsk;
    readonly signal: AbortSignal;
  }) => Promise<PluginHostDialogValue | "cancelled">;
  readonly secrets?: PluginSecrets;
  /** A tool-less model request for packages' observers; absent where the application has no model to ask. */
  readonly background?: BackgroundModelPorts;
  /** Past sessions of a profile, for packages granted `session.read`; absent where the application keeps no history. */
  readonly sessions?: SessionReadPorts;
  /** Compaction and title of the calling session, for packages granted `session.compact` or `session.name`. */
  readonly sessionControl?: SessionControlPorts;
  /** What the application does for channel packages; absent where it cannot run a message as a turn. */
  readonly channels?: Pick<ChannelPorts, "deliver" | "decide" | "record" | "redact"> &
    Partial<Pick<ChannelPorts, "open" | "loopbackDevelopment">>;
}

const MAX_LIVE_JOBS = 16;

/** The jobs packages registered, by instance, so a later report finds its job and a dead package's jobs end. */
export class PluginJobRegistry {
  readonly #jobs = new Map<string, { instanceId: string; handle: PluginJobHandle }>();
  readonly #start: PluginJobStarter;
  readonly #sendStop: (instanceId: string, jobId: string) => void;
  readonly #sendInput: (instanceId: string, jobId: string, text: string) => void;
  constructor(
    start: PluginJobStarter,
    /** Tells the package's process that the person stopped its job. */
    sendStop: (instanceId: string, jobId: string) => void,
    /** Hands text written to the job's stdin address to the package's process. */
    sendInput: (instanceId: string, jobId: string, text: string) => void,
  ) {
    this.#sendInput = sendInput;
    this.#start = start;
    this.#sendStop = sendStop;
  }
  #key = (instanceId: string, jobId: string) => `${instanceId}\u0000${jobId}`;

  register(
    instance: PluginHostInstance,
    identity: PluginSessionIdentity,
    effect: PluginHostJobRegister,
  ): void {
    const key = this.#key(instance.instanceId, effect.jobId);
    if (this.#jobs.has(key)) throw new EffectRefusal("occurrence-conflict");
    const live = [...this.#jobs.values()].filter((job) => job.instanceId === instance.instanceId);
    if (live.length >= MAX_LIVE_JOBS) throw new EffectRefusal("limit-exceeded");
    const handle = this.#start({
      identity,
      packageId: instance.package.id,
      title: effect.title,
      stop: effect.stoppable ? () => this.#sendStop(instance.instanceId, effect.jobId) : undefined,
      ...(effect.takesInput
        ? { input: (text) => this.#sendInput(instance.instanceId, effect.jobId, text) }
        : {}),
    });
    if (!handle) throw new EffectRefusal("limit-exceeded");
    this.#jobs.set(key, { instanceId: instance.instanceId, handle });
  }

  /** A package's report; one about a job that is gone or never was is dropped. */
  update(instanceId: PluginHostId, jobId: PluginHostId, update: PluginJobUpdate): void {
    const key = this.#key(instanceId, jobId);
    const job = this.#jobs.get(key);
    if (!job) return;
    job.handle.report(update);
    if (update.status !== undefined && update.status !== "running") this.#jobs.delete(key);
  }

  /** The package went away: its running jobs end as failed. */
  closeInstance(instanceId: PluginHostId): void {
    for (const [key, job] of this.#jobs) {
      if (job.instanceId !== instanceId) continue;
      job.handle.report({ status: "failed", append: "\n[the package stopped]\n" });
      this.#jobs.delete(key);
    }
  }
}

const packageKey = (origin: string, id: string) => `${origin}\u0000${id}`;

/**
 * Masks the secrets a package read from the host in whatever it publishes back: its call results,
 * what it shows and what it reports. Per package, and only values of 4 characters or more (shorter
 * ones cannot be told from ordinary text; the store refuses them).
 */
export class PluginSecretScrubber {
  readonly #values = new Map<string, Set<string>>();
  remember(origin: string, id: string, value: string): void {
    if (value.length < 4) return;
    const key = packageKey(origin, id);
    this.#values.set(key, (this.#values.get(key) ?? new Set()).add(value));
  }
  scrub<T>(origin: string, id: string, value: T): T {
    const known = this.#values.get(packageKey(origin, id));
    if (!known || known.size === 0) return value;
    const ordered = [...known].toSorted((a, b) => b.length - a.length);
    const walk = (item: unknown): unknown => {
      if (typeof item === "string")
        return ordered.reduce((s, v) => s.split(v).join("[redacted]"), item);
      if (Array.isArray(item)) return item.map(walk);
      if (item !== null && typeof item === "object")
        return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, walk(entry)]));
      return item;
    };
    return walk(value) as T;
  }
}

const SECRET_NAME = /^[A-Za-z0-9._ -]{0,128}$/u;

export interface SecretLookup {
  /** The secret setting the package's reviewed manifest declares under `secretId`. */
  declared(origin: string, packageId: string, secretId: string): PluginSecretSetting | undefined;
  readonly scrubber: PluginSecretScrubber;
}

/** `job.register`: adds the package's job to the session's table. */
export function createJobBackend(registry: PluginJobRegistry): EffectBackend {
  return {
    capMs: 5000,
    async prepare(effect, context) {
      if (effect.kind !== "job.register") throw new EffectRefusal("unavailable");
      const identity = context.occurrence.identity;
      if (!identity) throw new EffectRefusal("not-authorized");
      return {
        dispatch: () => {
          registry.register(context.occurrence.instance, identity, effect);
          return Promise.resolve({ status: "registered" });
        },
        release() {},
      };
    },
  };
}

/** `secret.read`: the value a person entered for a secret the package's manifest declares. */
export function createSecretBackend(secrets: PluginSecrets, lookup: SecretLookup): EffectBackend {
  return {
    capMs: 5000,
    async prepare(effect: PluginHostEffectSpec, context) {
      if (effect.kind !== "secret.read") throw new EffectRefusal("unavailable");
      const { package: pkg } = context.occurrence.instance;
      const setting = lookup.declared(pkg.origin, pkg.id, effect.secretId);
      if (!setting || !SECRET_NAME.test(effect.name) || (!setting.keyed && effect.name !== ""))
        throw new EffectRefusal("not-authorized");
      return {
        dispatch: (): Promise<PluginHostJson> => {
          const value = secrets.get({
            origin: pkg.origin,
            packageId: pkg.id,
            secretId: effect.secretId,
            name: effect.name,
          });
          if (value !== undefined) lookup.scrubber.remember(pkg.origin, pkg.id, value);
          return Promise.resolve({ secret: value ?? null });
        },
        release() {},
      };
    },
  };
}

/** `dialog.ask`: one question to the attached person, answered, skipped, timed out or unavailable. */
export function createDialogBackend(services: PluginHostServices): EffectBackend {
  return {
    // The longest dialog (600 s) plus a margin for the answer to travel.
    capMs: 610_000,
    async prepare(effect, context) {
      if (effect.kind !== "dialog.ask") throw new EffectRefusal("unavailable");
      const identity = context.occurrence.identity;
      if (!identity) throw new EffectRefusal("not-authorized");
      const { package: pkg } = context.occurrence.instance;
      return {
        dispatch: async (): Promise<PluginHostJson> => {
          const value = await services.dialog?.({
            identity,
            origin: { id: pkg.id, origin: pkg.origin },
            spec: effect,
            signal: context.signal,
          });
          if (value === "cancelled") throw new EffectCancellation();
          return (value ?? {
            outcome: "unavailable",
            selected: [],
            text: null,
          }) as unknown as PluginHostJson;
        },
        release() {},
      };
    },
  };
}

/** The address a package may ask to open (see `parseOpenableUrl`); a refusal otherwise. */
export function openableUrl(text: string): URL {
  const url = parseOpenableUrl(text);
  if (url === undefined) throw new EffectRefusal("not-authorized");
  return url;
}

/** `url.open`: asks the clients to open the address the person approved; a remote client shows it instead. */
export function createUrlOpenBackend(services: PluginHostServices): EffectBackend {
  return {
    capMs: 5000,
    async prepare(effect, context) {
      if (effect.kind !== "url.open") throw new EffectRefusal("unavailable");
      const identity = context.occurrence.identity;
      if (!identity) throw new EffectRefusal("not-authorized");
      const url = openableUrl(effect.url).href;
      return {
        dispatch: () =>
          Promise.resolve({
            status: services.openUrl?.({ identity, url }) ? "requested" : "unavailable",
          }),
        release() {},
      };
    },
  };
}

/** `session.handoff`: asks the screen to start the handed-off session the person approved; it waits for the run to end. */
export function createSessionHandoffBackend(services: PluginHostServices): EffectBackend {
  return {
    capMs: 5000,
    async prepare(effect, context) {
      if (effect.kind !== "session.handoff") throw new EffectRefusal("unavailable");
      const identity = context.occurrence.identity;
      if (!identity) throw new EffectRefusal("not-authorized");
      return {
        dispatch: () =>
          Promise.resolve({
            status: services.handoff?.({ identity, note: effect.note })
              ? "requested"
              : "unavailable",
          }),
        release() {},
      };
    },
  };
}
