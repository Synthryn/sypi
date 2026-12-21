import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";

/** One tool the model is offered, with the tokens its definition is estimated to cost per request. */
export interface ToolCost {
  readonly name: string;
  readonly source: "builtin" | "plugin" | "mcp";
  /** `definition` sizes the whole definition; `name` only the name, as the definition is not visible. */
  readonly basis: "definition" | "name";
  readonly tokens: number;
}

export type ToolPreview =
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly tools: readonly ToolCost[] };

/** The tools the active profile offers the model; reading calls no provider. */
export type ToolPreviewControl = (profileId?: string) => Promise<ToolPreview>;

/** The control member that reads it. */
export interface ToolPreviewControls {
  /** The tools the active profile offers the model, with estimated token costs. */
  toolPreview?: ToolPreviewControl | undefined;
}

/** `undefined` when the peer cannot preview. `profileId` names the active profile at each call. */
export function toolPreviewControl(
  peer: Pick<RemoteProfilePeer, "previewTools">,
  profileId: () => string | undefined,
): ToolPreviewControl | undefined {
  const preview = peer.previewTools?.bind(peer);
  if (preview === undefined) return undefined;
  return async (requested) => {
    const id = requested ?? profileId();
    if (id === undefined) return { status: "unavailable" };
    const value = await preview(id);
    if (value["status"] !== "ready" || !Array.isArray(value["tools"])) {
      return { status: "unavailable" };
    }
    return {
      status: "ready",
      tools: (value["tools"] as Record<string, unknown>[]).map((tool) => ({
        name: String(tool["name"]),
        source: tool["source"] === "plugin" ? "plugin" : "builtin",
        basis: tool["basis"] === "name" ? "name" : "definition",
        tokens: Number(tool["tokens"]),
      })),
    };
  };
}
