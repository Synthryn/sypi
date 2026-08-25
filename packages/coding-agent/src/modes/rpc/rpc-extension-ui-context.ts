/**
 * Extension UI context for RPC mode: implements the ExtensionUIContext
 * surface by round-tripping `extension_ui_request`/`extension_ui_response`
 * frames over the RPC protocol. Split out of rpc-mode.ts because this is a
 * large, self-contained adapter with no dependency on session lifecycle.
 */
import * as crypto from "node:crypto";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import type {
  ExtensionUIContext,
  ExtensionUIDialogOptions,
  ExtensionWidgetOptions,
  WorkingIndicatorOptions,
} from "../../core/extensions/index.ts";
import { createRuntimeUsageSnapshotReader } from "../../core/usage-runtime.ts";
import { type Theme, theme } from "../interactive/theme/theme.ts";
import type { RpcExtensionUIRequest, RpcExtensionUIResponse } from "./rpc-types.ts";

/** Extension UI requests awaiting a matching `extension_ui_response` frame. */
export type PendingExtensionRequests = Map<
  string,
  { resolve: (response: RpcExtensionUIResponse) => void; reject: (error: Error) => void }
>;

type RpcOutput = (obj: RpcExtensionUIRequest | object) => void;

/** Helper for dialog methods with signal/timeout support */
function createDialogPromise<T>(
  pendingExtensionRequests: PendingExtensionRequests,
  output: RpcOutput,
  opts: ExtensionUIDialogOptions | undefined,
  defaultValue: T,
  request: Record<string, unknown>,
  parseResponse: (response: RpcExtensionUIResponse) => T,
): Promise<T> {
  if (opts?.signal?.aborted) return Promise.resolve(defaultValue);

  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      opts?.signal?.removeEventListener("abort", onAbort);
      pendingExtensionRequests.delete(id);
    };

    const onAbort = () => {
      cleanup();
      resolve(defaultValue);
    };
    opts?.signal?.addEventListener("abort", onAbort, { once: true });

    if (opts?.timeout) {
      timeoutId = setTimeout(() => {
        cleanup();
        resolve(defaultValue);
      }, opts.timeout);
    }

    pendingExtensionRequests.set(id, {
      resolve: (response: RpcExtensionUIResponse) => {
        cleanup();
        resolve(parseResponse(response));
      },
      reject,
    });
    output({ type: "extension_ui_request", id, ...request } as RpcExtensionUIRequest);
  });
}

/**
 * Create an extension UI context that uses the RPC protocol.
 */
export function createExtensionUIContext(
  runtimeHost: AgentSessionRuntime,
  pendingExtensionRequests: PendingExtensionRequests,
  output: RpcOutput,
): ExtensionUIContext {
  return {
    select: (title, options, opts) =>
      createDialogPromise(
        pendingExtensionRequests,
        output,
        opts,
        undefined,
        { method: "select", title, options, timeout: opts?.timeout },
        (r) => ("cancelled" in r && r.cancelled ? undefined : "value" in r ? r.value : undefined),
      ),

    confirm: (title, message, opts) =>
      createDialogPromise(
        pendingExtensionRequests,
        output,
        opts,
        false,
        { method: "confirm", title, message, timeout: opts?.timeout },
        (r) => ("cancelled" in r && r.cancelled ? false : "confirmed" in r ? r.confirmed : false),
      ),

    input: (title, placeholder, opts) =>
      createDialogPromise(
        pendingExtensionRequests,
        output,
        opts,
        undefined,
        { method: "input", title, placeholder, timeout: opts?.timeout },
        (r) => ("cancelled" in r && r.cancelled ? undefined : "value" in r ? r.value : undefined),
      ),

    notify(message: string, type?: "info" | "warning" | "error"): void {
      // Fire and forget - no response needed
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "notify",
        message,
        notifyType: type,
      } as RpcExtensionUIRequest);
    },

    onTerminalInput(): () => void {
      // Raw terminal input not supported in RPC mode
      return () => {};
    },

    setStatus(key: string, text: string | undefined): void {
      // Fire and forget - no response needed
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "setStatus",
        statusKey: key,
        statusText: text,
      } as RpcExtensionUIRequest);
    },

    setWorkingMessage(message?: string): void {
      // Fire and forget - no response needed; a client that does not render
      // the working indicator simply ignores the frame.
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "setWorkingMessage",
        ...(message === undefined ? {} : { message }),
      } as RpcExtensionUIRequest);
    },

    setWorkingVisible(_visible: boolean): void {
      // Working visibility not supported in RPC mode - requires TUI loader access
    },

    setWorkingIndicator(_options?: WorkingIndicatorOptions): void {
      // Working indicator customization not supported in RPC mode - requires TUI loader access
    },

    setHiddenThinkingLabel(_label?: string): void {
      // Hidden thinking label not supported in RPC mode - requires TUI message rendering access
    },

    setWidget(key: string, content: unknown, options?: ExtensionWidgetOptions): void {
      // Only support string arrays in RPC mode - factory functions are ignored
      if (content === undefined || Array.isArray(content)) {
        output({
          type: "extension_ui_request",
          id: crypto.randomUUID(),
          method: "setWidget",
          widgetKey: key,
          widgetLines: content as string[] | undefined,
          widgetPlacement: options?.placement,
        } as RpcExtensionUIRequest);
      }
      // Component factories are not supported in RPC mode - would need TUI access
    },

    setFooter(_factory: unknown): void {
      // Custom footer not supported in RPC mode - requires TUI access
    },

    setHeader(_factory: unknown): void {
      // Custom header not supported in RPC mode - requires TUI access
    },

    setTitle(title: string): void {
      // Fire and forget - host can implement terminal title control
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "setTitle",
        title,
      } as RpcExtensionUIRequest);
    },

    async custom() {
      // RPC mode has no TUI to mount a component in. Extensions already read an
      // undefined resolution from `custom` as "dismissed without a result", so
      // that is what an unmountable component reports. The assertion is what
      // `Promise<T>` costs for an unconstrained T; widening the signature to
      // `Promise<T | undefined>` would state this in the type instead.
      return undefined as never;
    },

    async runBoard(options) {
      return { route: "dialog", value: await options.dialog() };
    },

    readUsageSnapshot: createRuntimeUsageSnapshotReader({
      agentDir: runtimeHost.services.agentDir,
      modelRuntime: runtimeHost.services.modelRuntime,
      profile: {
        cwd: runtimeHost.services.cwd,
        agentDir: runtimeHost.services.agentDir,
        projectTrusted: runtimeHost.services.settingsManager.isProjectTrusted(),
      },
    }),

    pasteToEditor(text: string): void {
      // Paste handling not supported in RPC mode - falls back to setEditorText
      this.setEditorText(text);
    },

    setEditorText(text: string): void {
      // Fire and forget - host can implement editor control
      output({
        type: "extension_ui_request",
        id: crypto.randomUUID(),
        method: "set_editor_text",
        text,
      } as RpcExtensionUIRequest);
    },

    getEditorText(): string {
      // Synchronous method can't wait for RPC response
      // Host should track editor state locally if needed
      return "";
    },

    async editor(title: string, prefill?: string): Promise<string | undefined> {
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        pendingExtensionRequests.set(id, {
          resolve: (response: RpcExtensionUIResponse) => {
            if ("cancelled" in response && response.cancelled) {
              resolve(undefined);
            } else if ("value" in response) {
              resolve(response.value);
            } else {
              resolve(undefined);
            }
          },
          reject,
        });
        output({
          type: "extension_ui_request",
          id,
          method: "editor",
          title,
          prefill,
        } as RpcExtensionUIRequest);
      });
    },

    addAutocompleteProvider(): void {
      // Autocomplete provider composition is not supported in RPC mode
    },

    setEditorComponent(): void {
      // Custom editor components not supported in RPC mode
    },

    getEditorComponent() {
      // Custom editor components not supported in RPC mode
      return undefined;
    },

    get theme() {
      return theme;
    },

    getAllThemes() {
      return [];
    },

    getTheme(_name: string) {
      return undefined;
    },

    setTheme(_theme: string | Theme) {
      // Theme switching not supported in RPC mode
      return { success: false, error: "Theme switching not supported in RPC mode" };
    },

    getToolsExpanded() {
      // Tool expansion not supported in RPC mode - no TUI
      return false;
    },

    setToolsExpanded(_expanded: boolean) {
      // Tool expansion not supported in RPC mode - no TUI
    },
  };
}
