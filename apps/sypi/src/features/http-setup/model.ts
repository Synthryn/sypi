import { BlockList, isIP } from "node:net";
import type { HttpSetupConfig } from "../../config/domains/http-setup.ts";
import {
  CREDENTIAL_SCHEMES,
  type CredentialScheme,
  type DestinationDraft,
  type DestinationsSource,
} from "../../runtime/destinations.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { idle, READY, type SetupPhase } from "../../state/setup-phase.ts";
import { fill } from "../../text/template.ts";

interface HttpForm {
  readonly url: string;
  /** Short name the destination ids and the credential carry; derived from the address when empty. */
  readonly name: string;
  readonly token: string;
  /** The email or user name sent with the token when the scheme is basic. */
  readonly username: string;
  readonly scheme: CredentialScheme;
}

/** An enabled package that offers the guided HTTP API setup. */
interface HttpTarget {
  readonly origin: string;
  readonly id: string;
  readonly name: string;
}

interface HttpSetupState {
  readonly open: boolean;
  /** The packages the destinations can be added to; loaded when the sheet opens. */
  readonly targets: readonly HttpTarget[];
  /** The chosen package (`origin id`); unset until chosen when more than one is offered. */
  readonly target: string | undefined;
  readonly phase: SetupPhase;
  readonly form: HttpForm;
}

export interface HttpSetup {
  readonly state: Store<HttpSetupState>;
  /** Opens the form; `hint` is `<address> [<name>]` from a plugin's Connect button, still editable. */
  readonly open: (hint?: string) => void;
  readonly close: () => void;
  readonly patchForm: (change: Partial<HttpForm>) => void;
  readonly nextScheme: () => void;
  readonly nextTarget: () => void;
  /** Create the destinations, add them to the package settings of the active profile, store the token. */
  readonly connect: () => Promise<void>;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const NAME = /^[A-Za-z0-9._-]{1,40}$/u;
const loopbackRange = new BlockList();
loopbackRange.addSubnet("127.0.0.0", 8, "ipv4");
loopbackRange.addAddress("::1", "ipv6");
const privateRange = new BlockList();
for (const [address, prefix] of [
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const)
  privateRange.addSubnet(address, prefix, "ipv4");

/** Whether a URL host is `localhost` or an address in `range`; a name that only starts like one is not. */
function within(range: BlockList, hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/gu, "");
  const family = isIP(host);
  return family === 0 ? host === "localhost" : range.check(host, family === 4 ? "ipv4" : "ipv6");
}

class Refused extends Error {}

export const keyOf = (t: HttpTarget): string => `${t.origin} ${t.id}`;

interface Listed {
  readonly destinationId: string;
}

/**
 * The guided HTTP API setup: one form instead of destinations, package settings and token in turn.
 * One destination per method sits at the address's folder, so each request the person approves needs
 * no destination of its own; running it again for another API adds that API's destinations.
 */
export function createHttpSetup(
  deps: {
    readonly destinations: DestinationsSource;
    readonly editor: ProfileEditorSource;
    readonly extensions: ExtensionsSource;
  },
  config: () => HttpSetupConfig,
): HttpSetup {
  const start = (): HttpSetupState => ({
    open: false,
    targets: [],
    target: undefined,
    phase: READY,
    form: { url: "", name: "", token: "", username: "", scheme: config().defaultScheme },
  });
  const state = createStore<HttpSetupState>(start());
  const patch = (next: Partial<HttpSetupState>): void => state.set((s) => ({ ...s, ...next }));

  async function offeredTargets(): Promise<readonly HttpTarget[]> {
    const offered = await deps.extensions.list();
    if (!offered.ok) throw new Refused(offered.reason);
    return offered.installed.flatMap((item) =>
      item.enabled && item.guidedSetup === "http-api" && item.origin !== undefined
        ? [{ origin: item.origin, id: item.id, name: item.displayName ?? item.name }]
        : [],
    );
  }

  async function load(): Promise<void> {
    try {
      const targets = await offeredTargets();
      const kept = state.get().target;
      const target = targets.some((t) => keyOf(t) === kept)
        ? kept
        : targets.length === 1 && targets[0] !== undefined
          ? keyOf(targets[0])
          : undefined;
      patch({ targets, target, phase: READY });
    } catch (error) {
      patch({
        phase: {
          kind: "failed",
          reason: fill(config().failed, { reason: (error as Error).message }),
        },
      });
    }
  }

  async function run(): Promise<string> {
    const c = config();
    const targets = await offeredTargets();
    if (targets.length === 0) throw new Refused(c.noPackage);
    // Never guess between packages: settings and destinations go only to the one the person chose.
    const target = targets.find((t) => keyOf(t) === state.get().target);
    if (target === undefined) throw new Refused(c.needTarget);
    const { form } = state.get();
    const url = URL.canParse(form.url.trim()) ? new URL(form.url.trim()) : undefined;
    if (
      url === undefined ||
      !["http:", "https:"].includes(url.protocol) ||
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== ""
    )
      throw new Refused(c.badUrl);
    const base = `${url.href.replace(/\/+$/u, "")}/`;
    const name = form.name.trim() || url.hostname.replace(/[^A-Za-z0-9]+/gu, "-").slice(0, 40);
    if (!NAME.test(name)) throw new Refused(c.badName);
    const token = form.token.trim();
    const username = form.username.trim();
    if (token !== "" && form.scheme === "basic" && (username === "" || username.includes(":")))
      throw new Refused(c.needUser);
    const prefix = `${c.destinationPrefix}-${name}`;
    const reference = token === "" ? null : prefix;
    const drafts: DestinationDraft[] = METHODS.map((method) => ({
      id: `${prefix}-${method.toLowerCase()}`,
      url: base,
      method,
      urlPrefix: true,
      allowPrivateAddresses:
        within(privateRange, url.hostname) || within(loopbackRange, url.hostname),
      loopbackDevelopment: within(loopbackRange, url.hostname) && url.protocol === "http:",
      credentialReference: reference,
      returnCredentialedResponseBody: true,
      ...(method === "GET" ? { maxResponseBytes: c.maxResponseBytes } : {}),
    }));
    let revisions = new Map<string, string>();
    for (const draft of drafts) {
      const listing = await deps.destinations.save(draft);
      if (!listing.ok) throw new Refused(listing.reason);
      revisions = new Map(listing.destinations.map((d) => [d.id, d.revision]));
    }
    const profiles = await deps.editor.list();
    if (!profiles.ok) throw new Refused(profiles.reason);
    const profile = profiles.active ?? profiles.profiles[0]?.id;
    if (profile === undefined) throw new Refused("there is no profile to hold the settings");
    const opened = await deps.editor.open(profile);
    if (!opened.ok) throw new Refused(opened.reason);
    // Another API's destinations stay; this address's earlier ones (same prefix) are replaced.
    const current = opened.draft.packages.find(
      (entry) => entry.origin === target.origin && entry.packageId === target.id,
    );
    const existing = parsedSettings(current?.value);
    const kept = (Array.isArray(existing["destinations"]) ? existing["destinations"] : []).filter(
      (entry: Listed) => !entry.destinationId.startsWith(`${prefix}-`),
    );
    const added = drafts.map((d) => {
      const revision = revisions.get(d.id);
      if (revision === undefined) throw new Refused(`the runtime did not keep destination ${d.id}`);
      return { destinationId: d.id, destinationRevision: revision, method: d.method, url: d.url };
    });
    const set = await deps.editor.setPackage(
      profile,
      target.origin,
      target.id,
      JSON.stringify({ ...existing, destinations: [...kept, ...added] }),
    );
    if (!set.ok) throw new Refused(set.reason);
    const saved = await deps.editor.save(profile);
    if (!saved.ok) throw new Refused(saved.reason);
    if (reference !== null) {
      const secret = form.scheme === "basic" ? `${username}:${token}` : token;
      const stored = await deps.destinations.setCredential?.(reference, secret, form.scheme);
      if (stored === undefined || !stored.ok)
        throw new Refused(stored?.reason ?? "this runtime does not keep plugin tokens");
    }
    return fill(c.done, {
      url: base,
      count: drafts.length,
      token: reference === null ? "" : " and a token",
    });
  }

  return {
    state,
    open(hint) {
      const [url = "", name = ""] = (hint ?? "").split(" ");
      patch({
        open: true,
        phase: { kind: "loading" },
        ...(url === ""
          ? {}
          : { form: { ...state.get().form, url, name: NAME.test(name) ? name : "" } }),
      });
      void load();
    },
    close: () => patch({ open: false, phase: READY }),
    patchForm: (change) => patch({ form: { ...state.get().form, ...change } }),
    nextScheme() {
      const { scheme } = state.get().form;
      const next =
        CREDENTIAL_SCHEMES[(CREDENTIAL_SCHEMES.indexOf(scheme) + 1) % CREDENTIAL_SCHEMES.length];
      patch({ form: { ...state.get().form, scheme: next ?? scheme } });
    },
    nextTarget() {
      const { targets, target } = state.get();
      if (targets.length === 0) return;
      const at = targets.findIndex((t) => keyOf(t) === target);
      const next = targets[(at + 1) % targets.length];
      if (next !== undefined) patch({ target: keyOf(next) });
    },
    async connect() {
      if (!idle(state.get().phase)) return;
      patch({ phase: { kind: "busy" } });
      try {
        const notice = await run();
        patch({
          phase: { kind: "done", notice },
          form: { ...state.get().form, token: "", username: "" },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        patch({ phase: { kind: "failed", reason: fill(config().failed, { reason }) } });
      }
    },
  };
}

/** The package's earlier settings as an object; anything else is treated as none. */
function parsedSettings(value: string | undefined): Record<string, unknown> {
  if (value === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
