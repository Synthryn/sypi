/**
 * Reply progress on the wire: each frame carries only the text after `offset`, not the whole reply.
 * Each side keeps what the other holds, per connection, so the sender works from what it really
 * wrote: a frame it held back or dropped is covered by the next one.
 */
import { encodeRpcNotification, parseRpcEnvelope } from "./rpc-envelope.ts";
import { isRecord } from "./value-guards.ts";
import type { ControlObject } from "./session-contract.ts";

export const PROGRESS_METHOD = "runtime.session.progress";

interface Reply {
  /** Every field but the text; sent again only when it changes. */
  readonly header: ControlObject;
  readonly key: string;
  readonly text: string;
}

export function progressEncoder() {
  const sent = new Map<string, Reply>();
  return {
    forget: (submissionId: string) => void sent.delete(submissionId),
    /** The delta frame to write instead of `params`; call `commit` once it is written. */
    encode(params: ControlObject): { frame: Uint8Array; commit(): void } | undefined {
      const { text, ...header }: ControlObject = params;
      const id = header["submissionId"];
      if (typeof id !== "string" || typeof text !== "string") return undefined;
      const key = JSON.stringify(header);
      const last = sent.get(id);
      let offset = 0;
      if (last !== undefined) {
        if (text.startsWith(last.text)) offset = last.text.length;
        else
          while (offset < text.length && text.charCodeAt(offset) === last.text.charCodeAt(offset))
            offset++;
        // Never cut a surrogate pair in two.
        if (offset > 0 && (text.charCodeAt(offset) & 0xfc00) === 0xdc00) offset--;
      }
      return {
        frame: encodeRpcNotification(PROGRESS_METHOD, {
          ...(last?.key === key ? { submissionId: id } : header),
          offset,
          delta: text.slice(offset),
        }),
        commit: () => void sent.set(id, { header, key, text }),
      };
    },
  };
}

export function progressDecoder() {
  const held = new Map<string, Reply>();
  return {
    /**
     * The frame listeners see, with the whole `text` again. Frames of other methods pass as they are;
     * a delta that does not fit what is held is dropped, and the reply's end brings the text.
     */
    decode(frame: Uint8Array): Uint8Array | undefined {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || !isRecord(envelope.params)) return frame;
      const params = envelope.params;
      const id = params["submissionId"];
      if (typeof id !== "string") return frame;
      if (envelope.method === "runtime.session.terminal") held.delete(id);
      const { offset, delta, ...rest } = params;
      if (envelope.method !== PROGRESS_METHOD || typeof delta !== "string") return frame;
      const last = held.get(id);
      const header = last === undefined || Object.keys(rest).length > 1 ? rest : last.header;
      const before = last?.text ?? "";
      if (typeof offset !== "number" || offset > before.length) return;
      const text = before.slice(0, offset) + delta;
      held.set(id, { header, key: "", text });
      return encodeRpcNotification(PROGRESS_METHOD, { ...header, text });
    },
  };
}
