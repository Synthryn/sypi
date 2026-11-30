import type { DestinationsConfig } from "../../config/domains/destinations.ts";
import type {
  DestinationDraft,
  DestinationsSource,
  NetworkDestination,
} from "../../runtime/destinations.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export interface DestinationForm {
  readonly mode: "new" | "edit";
  readonly id: string;
  readonly url: string;
  readonly credential: string;
  readonly method: "POST" | "GET" | "PATCH" | "PUT" | "DELETE";
  readonly allowPrivateAddresses: boolean;
  readonly loopbackDevelopment: boolean;
  readonly urlPrefix: boolean;
  readonly returnCredentialedResponseBody: boolean;
  readonly maxResponseBytes: string;
  readonly maxFileBytes: string;
}

export interface DestinationsState {
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly destinations: readonly NetworkDestination[];
  readonly error: string | undefined;
  readonly form: DestinationForm | undefined;
}

const START: DestinationsState = {
  open: false,
  status: "idle",
  destinations: [],
  error: undefined,
  form: undefined,
};

export interface Destinations {
  readonly state: Store<DestinationsState>;
  readonly refresh: () => Promise<void>;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  readonly startAdd: () => void;
  readonly startEdit: (id: string) => void;
  readonly patchForm: (change: Partial<DestinationForm>) => void;
  readonly cancelForm: () => void;
  readonly save: () => Promise<void>;
  readonly remove: () => Promise<void>;
}

/** What a form holds becomes the draft the runtime stores; an empty credential field means none. */
function draftOf(form: DestinationForm, bad: (field: string) => void): DestinationDraft {
  const bytes = (field: string, text: string): number | undefined => {
    if (text.trim() === "") return undefined;
    if (!/^\d+$/u.test(text.trim())) bad(field);
    return Number(text.trim());
  };
  const response = bytes("maxResponseBytes", form.maxResponseBytes);
  const file = bytes("maxFileBytes", form.maxFileBytes);
  return {
    id: form.id.trim(),
    url: form.url.trim(),
    method: form.method,
    allowPrivateAddresses: form.allowPrivateAddresses,
    loopbackDevelopment: form.loopbackDevelopment,
    credentialReference: form.credential.trim() === "" ? null : form.credential.trim(),
    ...(form.urlPrefix ? { urlPrefix: true } : {}),
    ...(form.returnCredentialedResponseBody ? { returnCredentialedResponseBody: true } : {}),
    ...(response === undefined ? {} : { maxResponseBytes: response }),
    ...(file === undefined ? {} : { maxFileBytes: file }),
  };
}

export function createDestinations(
  source: DestinationsSource,
  config: () => DestinationsConfig,
): Destinations {
  const state = createStore<DestinationsState>(START);
  const patch = (next: Partial<DestinationsState>): void => state.set((s) => ({ ...s, ...next }));
  const apply = (listing: Awaited<ReturnType<DestinationsSource["list"]>>, keepForm: boolean) => {
    if (listing.ok)
      patch({
        status: "ready",
        destinations: listing.destinations,
        error: undefined,
        ...(keepForm ? {} : { form: undefined }),
      });
    else
      patch({
        status: state.get().status === "idle" ? "failed" : state.get().status,
        error: listing.reason,
      });
    return listing.ok;
  };
  let requests = 0;
  const refresh = async (): Promise<void> => {
    const mine = ++requests;
    patch({ status: "loading" });
    const listing = await source.list();
    // A slower, older answer must not replace the newest one.
    if (mine !== requests) return;
    if (!apply(listing, true)) patch({ status: "failed", destinations: [] });
  };
  return {
    state,
    refresh,
    async open() {
      patch({ open: true });
      await refresh();
    },
    close: () => patch({ open: false, form: undefined }),
    startAdd: () =>
      patch({
        form: {
          mode: "new",
          id: "",
          url: "",
          credential: "",
          method: config().defaultMethod,
          allowPrivateAddresses: false,
          loopbackDevelopment: false,
          urlPrefix: false,
          returnCredentialedResponseBody: false,
          maxResponseBytes: "",
          maxFileBytes: "",
        },
      }),
    startEdit(id) {
      const found = state.get().destinations.find((row) => row.id === id);
      if (found === undefined) return;
      patch({
        form: {
          mode: "edit",
          id: found.id,
          url: found.url,
          credential: found.credentialReference ?? "",
          method: found.method,
          allowPrivateAddresses: found.allowPrivateAddresses,
          loopbackDevelopment: found.loopbackDevelopment,
          urlPrefix: found.urlPrefix === true,
          returnCredentialedResponseBody: found.returnCredentialedResponseBody === true,
          maxResponseBytes: found.maxResponseBytes?.toString() ?? "",
          maxFileBytes: found.maxFileBytes?.toString() ?? "",
        },
      });
    },
    patchForm(change) {
      const { form } = state.get();
      if (form !== undefined) patch({ form: { ...form, ...change } });
    },
    cancelForm: () => patch({ form: undefined, error: undefined }),
    async save() {
      const { form } = state.get();
      if (form === undefined) return;
      let invalid: string | undefined;
      const draft = draftOf(form, (field) => (invalid ??= field));
      if (invalid !== undefined) {
        patch({ error: config().badNumber.replace("{field}", invalid) });
        return;
      }
      apply(await source.save(draft), true);
      if (state.get().error === undefined) patch({ form: undefined });
    },
    async remove() {
      const { form } = state.get();
      if (form !== undefined) apply(await source.remove(form.id), false);
    },
  };
}
