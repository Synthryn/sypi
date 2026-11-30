import type { PluginGuidedSetup } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ForgeSetupConfig } from "../../config/domains/forge-setup.ts";
import type { DestinationDraft, DestinationsSource } from "../../runtime/destinations.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { ProfileEditorSource } from "../../runtime/profile-editor.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";

export interface ForgeForm {
  readonly url: string;
  readonly repository: string;
  readonly numbers: string;
  /** Also create the directory destination for the repository's other writes (when the package takes it). */
  readonly directory: boolean;
  /** The token as typed (the view draws a mask). */
  readonly token: string;
}

export interface ForgeSetupState {
  readonly open: boolean;
  /** True until the runtime has answered with its extension list (a cold runtime takes seconds). */
  readonly loading: boolean;
  readonly busy: boolean;
  /** The installed package for this recipe takes a directory write destination. */
  readonly offersDirectory: boolean;
  readonly form: ForgeForm;
  readonly notice: string | undefined;
  readonly error: string | undefined;
}

export interface ForgeSetup {
  readonly recipe: PluginGuidedSetup;
  readonly state: Store<ForgeSetupState>;
  readonly open: () => void;
  readonly close: () => void;
  readonly patchForm: (change: Partial<ForgeForm>) => void;
  /** Create the destinations, write the package settings into the active profile, store the token. */
  readonly connect: () => Promise<void>;
}

const EMPTY: ForgeForm = {
  url: "",
  repository: "",
  numbers: "",
  directory: false,
  token: "",
};
const START: ForgeSetupState = {
  open: false,
  loading: false,
  busy: false,
  offersDirectory: false,
  form: EMPTY,
  notice: undefined,
  error: undefined,
};
const REPOSITORY = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/u;
const LOOPBACK_HOST = /^(localhost|127\.|\[?::1\]?$)/u;

/** The package declares recipes by name; the directory variant is the API recipe plus a prefix write. */
const DIRECTORY = "git-host-api-directory";
const declares = (recipe: PluginGuidedSetup, declared: PluginGuidedSetup | undefined): boolean =>
  declared === recipe || (recipe === "git-host-api" && declared === DIRECTORY);

/** The repository's write directory under a typed server address, when both are usable. */
export function directoryUrl(form: ForgeForm): string | undefined {
  const server = form.url.trim().replace(/\/+$/u, "");
  const repository = form.repository.trim();
  return URL.canParse(server) && REPOSITORY.test(repository)
    ? `${server}/repos/${repository}/`
    : undefined;
}

class Refused extends Error {}

/**
 * The guided setup of a Git host: one form instead of destinations, package settings and token in
 * turn. The recipe picks which installed package it configures and where the API lives.
 */
export function createForgeSetup(
  deps: {
    readonly destinations: DestinationsSource;
    readonly editor: ProfileEditorSource;
    readonly extensions: ExtensionsSource;
  },
  config: () => ForgeSetupConfig,
  recipe: PluginGuidedSetup = "git-host",
): ForgeSetup {
  const state = createStore<ForgeSetupState>(START);
  const patch = (next: Partial<ForgeSetupState>): void => state.set((s) => ({ ...s, ...next }));

  async function offers(): Promise<void> {
    try {
      const listed = await deps.extensions.list();
      const item = listed.ok
        ? listed.installed.find((i) => i.enabled && declares(recipe, i.guidedSetup))
        : undefined;
      patch({ offersDirectory: item?.guidedSetup === DIRECTORY });
    } finally {
      patch({ loading: false });
    }
  }

  async function run(): Promise<string> {
    const c = config();
    const own =
      recipe === "git-host"
        ? { reference: c.credentialReference, prefix: c.destinationPrefix }
        : {
            reference: c.apiCredentialReference,
            prefix: c.apiDestinationPrefix,
          };
    const offered = await deps.extensions.list();
    if (!offered.ok) throw new Refused(offered.reason);
    const target = offered.installed.find(
      (item) => item.enabled && declares(recipe, item.guidedSetup) && item.origin !== undefined,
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
    const repository = form.repository.trim();
    if (repository !== "" && !REPOSITORY.test(repository)) throw new Refused(c.badRepository);
    const numbers = form.numbers
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    if (!numbers.every((part) => /^[1-9]\d{0,8}$/u.test(part))) throw new Refused(c.badNumbers);
    if (numbers.length > 0 && repository === "") throw new Refused(c.badRepository);
    const token = form.token.trim();
    const host = url.hostname;
    const local = {
      allowPrivateAddresses: PRIVATE_HOST.test(host),
      loopbackDevelopment: LOOPBACK_HOST.test(host) && url.protocol === "http:",
    };
    const credentialReference = token === "" ? null : own.reference;
    const api = recipe === "git-host" ? `${baseUrl}/api/v1/` : `${baseUrl}/`;
    const read: DestinationDraft = {
      id: `${own.prefix}-read`,
      url: api,
      method: "GET",
      urlPrefix: true,
      ...local,
      credentialReference,
      maxResponseBytes: c.maxResponseBytes,
      ...(token === "" ? {} : { returnCredentialedResponseBody: true }),
    };
    const targets =
      repository === ""
        ? []
        : [
            {
              id: `${own.prefix}-pr-create`,
              url: `${api}repos/${repository}/pulls`,
            },
            ...(recipe === "git-host"
              ? []
              : [
                  {
                    id: `${own.prefix}-issue-create`,
                    url: `${api}repos/${repository}/issues`,
                  },
                ]),
            ...numbers.flatMap((n) => [
              {
                id: `${own.prefix}-comment-${n}`,
                url: `${api}repos/${repository}/issues/${n}/comments`,
              },
              ...(recipe === "git-host"
                ? []
                : [
                    {
                      id: `${own.prefix}-review-${n}`,
                      url: `${api}repos/${repository}/pulls/${n}/reviews`,
                    },
                  ]),
            ]),
          ];
    const writes: DestinationDraft[] = targets.map((entry) => ({
      ...entry,
      method: "POST",
      ...local,
      credentialReference,
    }));
    const directory =
      target.guidedSetup === DIRECTORY && form.directory && repository !== ""
        ? ({
            id: `${own.prefix}-repo`,
            url: `${api}repos/${repository}/`,
            method: "POST",
            urlPrefix: true,
            ...local,
            credentialReference,
          } satisfies DestinationDraft)
        : undefined;
    const drafts = [read, ...writes, ...(directory === undefined ? [] : [directory])];
    let revisions = new Map<string, string>();
    for (const draft of drafts) {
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
      ...(repository === "" ? {} : { repository }),
      read: {
        destinationId: read.id,
        destinationRevision: revisionOf(read.id),
      },
      writes: [...writes, ...(directory === undefined ? [] : [directory])].map((d) => ({
        destinationId: d.id,
        destinationRevision: revisionOf(d.id),
        url: d.url,
        ...(d.urlPrefix === true ? { urlPrefix: true } : {}),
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
    if (token !== "") {
      const stored = await deps.destinations.setCredential?.(own.reference, token, "token");
      if (stored === undefined || !stored.ok)
        throw new Refused(stored?.reason ?? "this runtime does not keep plugin tokens");
    }
    return fill(c.done, {
      url: baseUrl,
      count: drafts.length,
      token: token === "" ? "" : c.tokenStored,
    });
  }

  return {
    recipe,
    state,
    open: () => {
      patch({
        open: true,
        loading: true,
        form: { ...state.get().form, directory: config().directoryWrites },
      });
      void offers();
    },
    close: () => patch({ open: false, error: undefined }),
    patchForm: (change) => patch({ form: { ...state.get().form, ...change } }),
    async connect() {
      if (state.get().busy || state.get().loading) return;
      patch({ busy: true, error: undefined, notice: undefined });
      try {
        const notice = await run();
        patch({
          busy: false,
          notice,
          form: { ...state.get().form, token: "" },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        patch({ busy: false, error: fill(config().failed, { reason }) });
      }
    },
  };
}
