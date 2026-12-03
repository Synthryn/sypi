import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import type { McpClientContext, McpClientFeature } from "./client-requests.ts";

const MAX_LISTED_FOLDERS = 8;

/** One server's remembered answer to "may it learn the folders", kept for as long as the runtime runs. */
export interface RootsConsent {
  get(): boolean | undefined;
  set(allowed: boolean): void;
}

export interface RootsFeature extends McpClientFeature {
  /** Whether the server has been told the folders. */
  shared(): boolean;
}

/**
 * Answers `roots/list` with the workspace and its added folders. With the setting on every asking
 * server is told; with `ask` the person sees the exact folders and decides once per server; with
 * `off` nothing is advertised and nothing is answered. A refusal is an empty list, never an error.
 */
export function rootsFeature(
  context: McpClientContext,
  folders: () => Promise<readonly string[]>,
  consent: RootsConsent,
): RootsFeature {
  let told = false;
  const permitted = async (list: readonly string[], signal: AbortSignal): Promise<boolean> => {
    const mode = context.policy().roots;
    if (mode === "on") return true;
    if (mode === "off") return false;
    const known = consent.get();
    if (known !== undefined) return known;
    const shown = list.slice(0, MAX_LISTED_FOLDERS);
    const more = list.length - shown.length;
    const answer = await context.dialog(
      {
        kind: "dialog.ask",
        dialog: "confirm",
        title: `${context.server.name} asks for your workspace folders`,
        message: [
          "It will be told:",
          ...shown,
          ...(more > 0 ? [`and ${more} more`] : []),
          "",
          "It learns only these paths; it cannot read them through this.",
        ].join("\n"),
        confirmLabel: "Share folders",
        declineLabel: "Do not share",
        timeoutSeconds: context.policy().elicitationSeconds,
      },
      signal,
    );
    if (answer === "cancelled" || answer.outcome !== "answered") return false;
    consent.set(answer.confirmed === true);
    return answer.confirmed === true;
  };
  return {
    capability: { roots: { listChanged: true } },
    shared: () => told,
    async handle(method, _params, signal) {
      if (method !== "roots/list" || context.policy().roots === "off") return undefined;
      const list = await folders();
      if (!(await permitted(list, signal))) return { result: { roots: [] } };
      told = true;
      return {
        result: {
          roots: list.map((path) => ({ uri: pathToFileURL(path).href, name: basename(path) })),
        },
      };
    },
  };
}
