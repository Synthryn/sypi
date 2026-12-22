import type { McpConfig } from "../../config/domains/mcp.ts";
import {
  offeredTools,
  UNAVAILABLE,
  type McpScope,
  type McpServerView,
  type McpSource,
  type McpToolFilter,
} from "../../runtime/mcp.ts";
import { graphemes } from "../../text/graphemes.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { HEADER_NAME, HEADER_VALUE, parseTimeout, toggleTool } from "./fields.ts";
import { createProjectFile, type ProjectFile } from "./project-file.ts";
import { createSignIn, type SignIn } from "./signin.ts";

/** Arguments as typed in one line: separated by spaces, with "double quotes" around one that holds spaces. */
export function splitArgs(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map((match) => match[1] ?? match[2] ?? "");
}

export const joinArgs = (argv: readonly string[]): string =>
  argv.map((arg) => (arg === "" || /\s/u.test(arg) ? `"${arg}"` : arg)).join(" ");

/**
 * The secret after the person edited its masked display: every mask glyph stands for the stored
 * character at that place and everything else is new. Editing at the end (typing, pasting,
 * backspace) is exact; that is all a masked field offers.
 */
export function editMasked(secret: string, display: string, mask: string): string {
  const chars = graphemes(display);
  const kept = chars.filter((char) => char === mask).length;
  const typed = chars.filter((char) => char !== mask).join("");
  return graphemes(secret).slice(0, kept).join("") + typed;
}

/** `secret` as its masked field shows it: one `mask` glyph per character. */
export const maskText = (secret: string, mask: string): string =>
  mask.repeat(graphemes(secret).length);

export interface McpForm {
  readonly mode: "new" | "edit";
  readonly id: string;
  readonly name: string;
  readonly kind: "stdio" | "remote";
  readonly command: string;
  readonly args: string;
  readonly url: string;
  /** What the person typed for the token; `undefined` leaves the stored one alone, `""` deletes it. */
  readonly secret: string | undefined;
  readonly hasSecret: boolean;
  /** The environment variables a command server starts with; `value` is new text, `undefined` keeps the stored one. */
  readonly env: readonly { readonly name: string; readonly value: string | undefined }[];
  /** The variable being added: its name and (unmasked) value as typed. */
  readonly envName: string;
  readonly envValue: string;
  /** The extra headers a remote server receives; `value` is new text, `undefined` keeps the stored one. */
  readonly headers: readonly { readonly name: string; readonly value: string | undefined }[];
  readonly headerName: string;
  readonly headerValue: string;
  /** Seconds as typed; empty uses the global limit. */
  readonly timeout: string;
  readonly toolFilter: McpToolFilter | undefined;
  readonly scope: McpScope;
  readonly enabled: boolean;
}

interface McpState {
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly servers: readonly McpServerView[];
  readonly error: string | undefined;
  readonly form: McpForm | undefined;
  readonly confirming: string | undefined;
  /** The server a test connection is running for. */
  readonly testing: string | undefined;
}

const START: McpState = {
  open: false,
  status: "idle",
  servers: [],
  error: undefined,
  form: undefined,
  confirming: undefined,
  testing: undefined,
};

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+|-+$/gu, "");

export interface Mcp {
  readonly state: Store<McpState>;
  readonly refresh: () => Promise<void>;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  readonly startAdd: () => void;
  readonly startEdit: (id: string) => void;
  readonly patchForm: (change: Partial<McpForm>) => void;
  /** The token field changed to `display`. */
  readonly editSecret: (display: string) => void;
  readonly removeSecret: () => void;
  /** The environment value field changed to `display`. */
  readonly editEnvValue: (display: string) => void;
  /** Add the typed variable, or give an existing one a new value. */
  readonly addEnv: () => void;
  readonly removeEnv: (name: string) => void;
  /** The header value field changed to `display`. */
  readonly editHeaderValue: (display: string) => void;
  readonly addHeader: () => void;
  readonly removeHeader: (name: string) => void;
  /** Show or hide a tool of the edited server from the model. */
  readonly toggleTool: (name: string) => void;
  readonly cancelForm: () => void;
  readonly save: () => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
  readonly cancelRemove: () => void;
  readonly setEnabled: (id: string, enabled: boolean) => Promise<void>;
  readonly test: (id: string) => Promise<void>;
  readonly signIn: SignIn;
  /** Revoke and forget a server's OAuth sign-in. */
  readonly signOut: (id: string) => Promise<void>;
  /** The workspace file's servers; absent when the runtime does not offer them. */
  readonly projectFile: ProjectFile | undefined;
}

export function createMcp(source: McpSource, config: () => McpConfig): Mcp {
  const state = createStore<McpState>(START);
  const patch = (next: Partial<McpState>): void => state.set((s) => ({ ...s, ...next }));
  let requests = 0;
  const refresh = async (): Promise<void> => {
    const mine = ++requests;
    patch({ status: "loading" });
    const listing = await source.list();
    // A slower, older answer must not replace the newest one.
    if (mine !== requests) return;
    if (listing.ok) patch({ status: "ready", servers: listing.servers });
    else patch({ status: "failed", servers: [], error: listing.reason });
  };
  const change = async (
    done: Promise<{ ok: boolean; reason?: string }>,
    after: Partial<McpState> = {},
  ): Promise<void> => {
    const result = await done;
    if (result.ok) {
      patch({ error: undefined, confirming: undefined, ...after });
      await refresh();
    } else patch({ error: result.reason ?? "the runtime refused" });
  };
  const patchForm = (next: Partial<McpForm>): void => {
    const { form } = state.get();
    if (form !== undefined) patch({ form: { ...form, ...next } });
  };
  /** A masked field changed to `display`: work out the value behind the masks. */
  const editMaskedField =
    (field: "secret" | "envValue" | "headerValue") =>
    (display: string): void => {
      const { form } = state.get();
      if (form === undefined) return;
      patchForm({ [field]: editMasked(form[field] ?? "", display, config().maskGlyph) });
    };
  const signIn = createSignIn({ source, config, changed: refresh });
  // `source` may be a forwarding proxy whose runtime arrives later, so look when asked and call
  // through it each time (never keep a method bound to the runtime of the moment).
  let projectFile: ProjectFile | undefined;
  const projectFileNow = (): ProjectFile | undefined => {
    if (
      projectFile === undefined &&
      typeof source.projectFile === "function" &&
      typeof source.approveProjectFile === "function"
    ) {
      const gone = { ok: false, reason: UNAVAILABLE } as const;
      projectFile = createProjectFile(
        async () => (await source.projectFile?.()) ?? gone,
        async (id, digest) => (await source.approveProjectFile?.(id, digest)) ?? gone,
        refresh,
      );
    }
    return projectFile;
  };
  return {
    signIn,
    get projectFile() {
      return projectFileNow();
    },
    state,
    refresh,
    async open() {
      patch({ open: true });
      await refresh();
    },
    close() {
      signIn.dispose();
      patch({ open: false, form: undefined, confirming: undefined });
    },
    startAdd: () =>
      patch({
        error: undefined,
        confirming: undefined,
        form: {
          mode: "new",
          id: "",
          name: "",
          kind: "stdio",
          command: "",
          args: "",
          url: "",
          secret: undefined,
          hasSecret: false,
          env: [],
          envName: "",
          envValue: "",
          headers: [],
          headerName: "",
          headerValue: "",
          timeout: "",
          toolFilter: undefined,
          scope: config().newScope,
          enabled: true,
        },
      }),
    startEdit(id) {
      const server = state.get().servers.find((candidate) => candidate.id === id);
      if (server === undefined) return;
      const { transport } = server;
      patch({
        error: undefined,
        confirming: undefined,
        form: {
          mode: "edit",
          id,
          name: server.name,
          kind: transport.kind,
          command: transport.kind === "stdio" ? transport.command : "",
          args: transport.kind === "stdio" ? joinArgs(transport.argv) : "",
          url: transport.kind === "remote" ? transport.url : "",
          secret: undefined,
          hasSecret: server.hasSecret,
          env:
            transport.kind === "stdio"
              ? (transport.env ?? []).map((name) => ({ name, value: undefined }))
              : [],
          envName: "",
          envValue: "",
          headers:
            transport.kind === "remote"
              ? (transport.headers ?? []).map((name) => ({ name, value: undefined }))
              : [],
          headerName: "",
          headerValue: "",
          timeout: server.timeoutSeconds === undefined ? "" : String(server.timeoutSeconds),
          toolFilter: server.toolFilter,
          scope: server.scope,
          enabled: server.enabled,
        },
      });
    },
    patchForm,
    editSecret: editMaskedField("secret"),
    removeSecret: () => patchForm({ secret: "", hasSecret: false }),
    editEnvValue: editMaskedField("envValue"),
    addEnv() {
      const { form } = state.get();
      if (form === undefined) return;
      const name = form.envName.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) {
        return patch({ error: "an environment variable name is letters, digits and _" });
      }
      const kept = form.env.filter((entry) => entry.name !== name);
      patch({ error: undefined });
      patchForm({
        env: [...kept, { name, value: form.envValue === "" ? undefined : form.envValue }],
        envName: "",
        envValue: "",
      });
    },
    removeEnv(name) {
      const { form } = state.get();
      if (form !== undefined) patchForm({ env: form.env.filter((entry) => entry.name !== name) });
    },
    editHeaderValue: editMaskedField("headerValue"),
    addHeader() {
      const { form } = state.get();
      if (form === undefined) return;
      const name = form.headerName.trim();
      if (!HEADER_NAME.test(name)) return patch({ error: config().headerNameInvalid });
      if (form.headerValue !== "" && !HEADER_VALUE.test(form.headerValue))
        return patch({ error: config().headerValueInvalid });
      // Header names are case-insensitive: the new spelling replaces the old.
      const kept = form.headers.filter((entry) => entry.name.toLowerCase() !== name.toLowerCase());
      patch({ error: undefined });
      patchForm({
        headers: [...kept, { name, value: form.headerValue === "" ? undefined : form.headerValue }],
        headerName: "",
        headerValue: "",
      });
    },
    removeHeader(name) {
      const { form } = state.get();
      if (form !== undefined)
        patchForm({ headers: form.headers.filter((entry) => entry.name !== name) });
    },
    toggleTool(name) {
      const { form } = state.get();
      if (form === undefined) return;
      const server = state.get().servers.find((each) => each.id === form.id);
      const tools = server === undefined ? [] : offeredTools(server);
      patchForm({ toolFilter: toggleTool(form.toolFilter, name, tools) });
    },
    cancelForm: () => patch({ form: undefined }),
    async save() {
      const { form } = state.get();
      if (form === undefined) return;
      const name = form.name.trim();
      const id = form.mode === "edit" ? form.id : form.id.trim() || slug(name);
      if (name === "" || id === "") return patch({ error: "give the server a name" });
      if (form.mode === "new" && state.get().servers.some((server) => server.id === id)) {
        return patch({ error: `a server with id ${id} already exists` });
      }
      if (form.kind === "stdio" && form.command.trim() === "") {
        return patch({ error: "give the command to start the server with" });
      }
      if (form.kind === "remote" && form.url.trim() === "") {
        return patch({ error: "give the server's URL" });
      }
      const timeout = parseTimeout(form.timeout, form.mode === "edit");
      if ("error" in timeout) return patch({ error: timeout.error });
      await change(
        source.save({
          id,
          name,
          enabled: form.enabled,
          scope: form.scope,
          transport:
            form.kind === "stdio"
              ? {
                  kind: "stdio",
                  command: form.command.trim(),
                  argv: splitArgs(form.args),
                  env: form.env.map((entry) => entry.name),
                }
              : {
                  kind: "remote",
                  url: form.url.trim(),
                  headers: form.headers.map((entry) => entry.name),
                },
          ...(timeout.value === undefined ? {} : { timeoutSeconds: timeout.value }),
          // A saved filter that is now empty is removed; a new server with none carries none.
          ...(form.toolFilter !== undefined
            ? { toolFilter: form.toolFilter }
            : form.mode === "edit"
              ? { toolFilter: null }
              : {}),
          ...(form.kind === "remote"
            ? {
                headerValues: Object.fromEntries(
                  form.headers.flatMap((entry) =>
                    entry.value === undefined ? [] : [[entry.name, entry.value]],
                  ),
                ),
              }
            : {}),
          ...(form.kind === "stdio"
            ? {
                envValues: Object.fromEntries(
                  form.env.flatMap((entry) =>
                    entry.value === undefined ? [] : [[entry.name, entry.value]],
                  ),
                ),
              }
            : {}),
          ...(form.kind === "remote" && form.secret !== undefined ? { secret: form.secret } : {}),
        }),
        { form: undefined },
      );
    },
    async remove(id) {
      if (config().confirmRemove && state.get().confirming !== id) {
        patch({ confirming: id, form: undefined });
        return;
      }
      await change(source.remove(id));
    },
    cancelRemove: () => patch({ confirming: undefined }),
    setEnabled: (id, enabled) => change(source.setEnabled(id, enabled)),
    async test(id) {
      patch({ testing: id, error: undefined });
      const result = await source.test(id);
      patch({ testing: undefined, ...(result.ok ? {} : { error: result.reason }) });
      await refresh();
    },
    signOut: (id) => change(source.signOut(id)),
  };
}
