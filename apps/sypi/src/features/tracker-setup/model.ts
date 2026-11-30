import type { TrackerSetupConfig } from "../../config/domains/tracker-setup.ts";
import type { DestinationDraft, DestinationsSource } from "../../runtime/destinations.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

export interface TrackerForm {
  readonly url: string;
  readonly workspace: string;
  /** The API key as typed (the view draws a mask). */
  readonly key: string;
}

export interface TrackerSetupState {
  readonly open: boolean;
  /** True until the runtime has answered with its extension list (a cold runtime takes seconds). */
  readonly loading: boolean;
  readonly busy: boolean;
  readonly form: TrackerForm;
  readonly notice: string | undefined;
  readonly error: string | undefined;
}

export interface TrackerSetup {
  readonly state: Store<TrackerSetupState>;
  readonly open: () => void;
  readonly close: () => void;
  readonly patchForm: (change: Partial<TrackerForm>) => void;
  /** Create the destinations, write the package settings into the active profile, store the key. */
  readonly connect: () => Promise<void>;
}

const START: TrackerSetupState = {
  open: false,
  loading: false,
  busy: false,
  form: { url: "", workspace: "", key: "" },
  notice: undefined,
  error: undefined,
};
const SLUG = /^[A-Za-z0-9._-]{1,100}$/u;
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/u;
const LOOPBACK_HOST = /^(localhost|127\.|\[?::1\]?$)/u;

class Refused extends Error {}

/**
 * The guided setup of a work tracker: one form instead of destinations, package settings and key in
 * turn. Reads reach the server's API; writes are one POST and one PATCH destination at the
 * workspace's folder, so each change the person approves needs no destination of its own.
 */
export function createTrackerSetup(
  deps: {
    readonly destinations: DestinationsSource;
    readonly editor: ProfileEditorSource;
    readonly extensions: ExtensionsSource;
  },
  config: () => TrackerSetupConfig,
): TrackerSetup {
  const state = createStore<TrackerSetupState>(START);
  const patch = (next: Partial<TrackerSetupState>): void => state.set((s) => ({ ...s, ...next }));

  async function load(): Promise<void> {
    try {
      await deps.extensions.list();
    } finally {
      patch({ loading: false });
    }
  }

  async function run(): Promise<string> {
    const c = config();
    const offered = await deps.extensions.list();
    if (!offered.ok) throw new Refused(offered.reason);
    const target = offered.installed.find(
      (item) => item.enabled && item.guidedSetup === "work-tracker" && item.origin !== undefined,
    );
    if (target?.origin === undefined) throw new Refused(c.noPackage);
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
    const baseUrl = url.href.replace(/\/+$/u, "");
    const workspace = form.workspace.trim();
    if (!SLUG.test(workspace)) throw new Refused(c.badWorkspace);
    const key = form.key.trim();
    if (key === "") throw new Refused(c.noKey);
    const local = {
      allowPrivateAddresses: PRIVATE_HOST.test(url.hostname),
      loopbackDevelopment: LOOPBACK_HOST.test(url.hostname) && url.protocol === "http:",
    };
    const shared = {
      ...local,
      urlPrefix: true,
      credentialReference: c.credentialReference,
      returnCredentialedResponseBody: true,
    } as const;
    const read: DestinationDraft = {
      ...shared,
      id: `${c.destinationPrefix}-read`,
      url: `${baseUrl}/api/v1/`,
      method: "GET",
      maxResponseBytes: c.maxResponseBytes,
    };
    const folder = `${baseUrl}/api/v1/workspaces/${encodeURIComponent(workspace)}/`;
    const writes: DestinationDraft[] = (["POST", "PATCH"] as const).map((method) => ({
      ...shared,
      id: `${c.destinationPrefix}-${method.toLowerCase()}`,
      url: folder,
      method,
    }));
    let revisions = new Map<string, string>();
    for (const draft of [read, ...writes]) {
      const listing = await deps.destinations.save(draft);
      if (!listing.ok) throw new Refused(listing.reason);
      revisions = new Map(listing.destinations.map((d) => [d.id, d.revision]));
    }
    const revisionOf = (id: string): string => {
      const found = revisions.get(id);
      if (found === undefined) throw new Refused(`the runtime did not keep destination ${id}`);
      return found;
    };
    const value = {
      baseUrl,
      workspace,
      read: { destinationId: read.id, destinationRevision: revisionOf(read.id) },
      writes: writes.map((d) => ({
        destinationId: d.id,
        destinationRevision: revisionOf(d.id),
        url: d.url,
        method: d.method,
      })),
    };
    const profiles = await deps.editor.list();
    if (!profiles.ok) throw new Refused(profiles.reason);
    const profile = profiles.active ?? profiles.profiles[0]?.id;
    if (profile === undefined) throw new Refused("there is no profile to hold the settings");
    const opened = await deps.editor.open(profile);
    if (!opened.ok) throw new Refused(opened.reason);
    const set = await deps.editor.setPackage(
      profile,
      target.origin,
      target.id,
      JSON.stringify(value),
    );
    if (!set.ok) throw new Refused(set.reason);
    const saved = await deps.editor.save(profile);
    if (!saved.ok) throw new Refused(saved.reason);
    const stored = await deps.destinations.setCredential?.(c.credentialReference, key, "X-API-Key");
    if (stored === undefined || !stored.ok)
      throw new Refused(stored?.reason ?? "this runtime does not keep plugin tokens");
    return fill(c.done, { url: baseUrl, workspace, count: 3 });
  }

  return {
    state,
    open: () => {
      patch({ open: true, loading: true });
      void load();
    },
    close: () => patch({ open: false, error: undefined }),
    patchForm: (change) => patch({ form: { ...state.get().form, ...change } }),
    async connect() {
      if (state.get().busy || state.get().loading) return;
      patch({ busy: true, error: undefined, notice: undefined });
      try {
        const notice = await run();
        patch({ busy: false, notice, form: { ...state.get().form, key: "" } });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        patch({ busy: false, error: fill(config().failed, { reason }) });
      }
    },
  };
}
