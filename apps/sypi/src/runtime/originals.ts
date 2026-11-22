import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";

/** Where a tool output's stored original lives. */
export interface OriginalRef {
  readonly submissionId: string;
  readonly effectId: string;
}

/** How completely the output was captured; independent of how much of it is read. */
export interface CaptureNote {
  readonly partial: boolean;
  /** Per-stream storage limit in bytes, when the runtime states one. */
  readonly limitBytes: number | undefined;
}

export type OriginalRead =
  | {
      readonly status: "available";
      /** The first window of the stored text (at most 8 KiB). */
      readonly text: string;
      /** True when the original holds more than `text`. */
      readonly truncated: boolean;
      readonly totalBytes: number;
      readonly capture: CaptureNote | undefined;
      /** `undefined` when the runtime could not say. */
      readonly pinned: boolean | undefined;
    }
  | { readonly status: "expired" | "unavailable"; readonly capture: CaptureNote | undefined };

export type OriginalWindow =
  | {
      readonly status: "available";
      /** The window's bytes as text; `undefined` when the window ends inside a character. */
      readonly text: string | undefined;
      readonly base64: string;
      readonly byteLength: number;
      readonly capture: CaptureNote | undefined;
    }
  | { readonly status: "expired" | "unavailable"; readonly capture: CaptureNote | undefined };

export type PinOutcome = "pinned" | "unpinned" | "expired" | "unavailable";

export type RetentionSave = {
  readonly status: "updated" | "conflict";
  readonly revision: number;
  readonly days: number;
};

/** Stored originals of tool outputs: reading, paging, pinning and how long they are kept. */
export interface OriginalsControl {
  read(ref: OriginalRef): Promise<OriginalRead>;
  /** One window of the stored bytes; rejects when the range is invalid. */
  window(ref: OriginalRef, offset: number, length: number): Promise<OriginalWindow>;
  pin(ref: OriginalRef, pinned: boolean): Promise<PinOutcome>;
  retention(): Promise<{ readonly revision: number; readonly days: number }>;
  setRetention(expectedRevision: number, days: number): Promise<RetentionSave>;
}

type Peer = Pick<
  RemoteProfilePeer,
  | "getSessionOriginal"
  | "getSessionOriginalRange"
  | "pinSessionOriginal"
  | "getSessionOriginalLifetime"
  | "getOriginalRetentionSettings"
  | "setOriginalRetentionSettings"
>;

function captureOf(value: Readonly<Record<string, unknown>>): CaptureNote | undefined {
  if (value["captureStatus"] !== "partial") return undefined;
  const limit = value["storageLimitBytes"];
  return {
    partial: true,
    limitBytes: typeof limit === "number" && Number.isSafeInteger(limit) ? limit : undefined,
  };
}

/** `undefined` when the peer keeps no originals. */
export function originalsControl(peer: Peer): OriginalsControl | undefined {
  const get = peer.getSessionOriginal?.bind(peer);
  const range = peer.getSessionOriginalRange?.bind(peer);
  const pin = peer.pinSessionOriginal?.bind(peer);
  const lifetime = peer.getSessionOriginalLifetime?.bind(peer);
  const settings = peer.getOriginalRetentionSettings?.bind(peer);
  const save = peer.setOriginalRetentionSettings?.bind(peer);
  if (
    get === undefined ||
    range === undefined ||
    pin === undefined ||
    lifetime === undefined ||
    settings === undefined ||
    save === undefined
  ) {
    return undefined;
  }
  return {
    async read(ref) {
      const value = await get(ref.submissionId, ref.effectId);
      const capture = captureOf(value);
      if (value["status"] === "expired") return { status: "expired", capture };
      if (value["status"] !== "available") return { status: "unavailable", capture };
      if (typeof value["text"] !== "string" || typeof value["totalBytes"] !== "number") {
        throw new Error("invalid original");
      }
      const stored = await lifetime(ref.submissionId, ref.effectId);
      return {
        status: "available",
        text: value["text"],
        truncated: value["truncated"] === true,
        totalBytes: value["totalBytes"],
        capture,
        pinned: stored["status"] === "available" ? stored["pinned"] === true : undefined,
      };
    },
    async window(ref, offset, length) {
      const value = await range(ref.submissionId, ref.effectId, offset, length);
      const capture = captureOf(value);
      if (value["status"] === "expired") return { status: "expired", capture };
      if (value["status"] !== "available") return { status: "unavailable", capture };
      const base64 = value["base64"];
      const byteLength = value["byteLength"];
      if (typeof base64 !== "string" || typeof byteLength !== "number") {
        throw new Error("invalid original range");
      }
      let text: string | undefined;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(base64, "base64"));
      } catch {
        // A window edge can split a multi-byte character; the view shows the exact bytes instead.
        text = undefined;
      }
      return { status: "available", text, base64, byteLength, capture };
    },
    async pin(ref, pinned) {
      const value = await pin(ref.submissionId, ref.effectId, pinned);
      const status = value["status"];
      return status === "pinned" || status === "unpinned" || status === "expired"
        ? status
        : "unavailable";
    },
    async retention() {
      const value = await settings();
      return { revision: value.revision, days: value.retentionDays };
    },
    async setRetention(expectedRevision, days) {
      const value = await save(expectedRevision, days);
      return {
        status: value["status"] === "updated" ? "updated" : "conflict",
        revision: Number(value["revision"]),
        days: Number(value["retentionDays"]),
      };
    },
  };
}
