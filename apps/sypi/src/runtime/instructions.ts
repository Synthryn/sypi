import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";

export interface InstructionSource {
  readonly kind: string;
  readonly id: string;
}

export interface InstructionRevision {
  readonly profileId: string;
  /** `available` carries a revision; the others say why none could be read. */
  readonly status: string;
  readonly revision: string | undefined;
}

export type InstructionPreview =
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      /** The instructions as the next admission would compose them. */
      readonly text: string;
      readonly settingsRevision: number;
      readonly skillCount: number;
      readonly sources: readonly InstructionSource[];
      readonly revisions: readonly InstructionRevision[];
    };

/**
 * The instructions the next admission would use, composed from the active profile's current
 * configuration. Reading it admits nothing and calls no provider; work already sent or queued
 * keeps the instructions it captured.
 */
export type InstructionPreviewControl = (profileId?: string) => Promise<InstructionPreview>;

/** `undefined` when the peer cannot preview. `profileId` names the active profile at each call. */
export function instructionPreviewControl(
  peer: Pick<RemoteProfilePeer, "previewInstructions">,
  profileId: () => string | undefined,
): InstructionPreviewControl | undefined {
  const preview = peer.previewInstructions?.bind(peer);
  if (preview === undefined) return undefined;
  return async (requested) => {
    const id = requested ?? profileId();
    if (id === undefined) return { status: "unavailable" };
    const value = await preview(id);
    if (value["status"] !== "ready" || typeof value["instructions"] !== "string") {
      return { status: "unavailable" };
    }
    const list = (field: string): readonly Record<string, unknown>[] =>
      Array.isArray(value[field]) ? (value[field] as Record<string, unknown>[]) : [];
    return {
      status: "ready",
      text: value["instructions"],
      settingsRevision: Number(value["settingsRevision"]),
      skillCount: Number(value["skillCount"]),
      sources: list("sources").map((source) => ({
        kind: String(source["kind"]),
        id: String(source["id"]),
      })),
      revisions: list("revisions").map((revision) => ({
        profileId: String(revision["profileId"]),
        status: String(revision["status"]),
        revision: typeof revision["revision"] === "string" ? revision["revision"] : undefined,
      })),
    };
  };
}
