import { MAX_CONTROL_FRAME_BYTES } from "./session-contract.ts";

/** Sent in the authentication reply; raise it when an older client cannot use a newer runtime. */
export const PRIVATE_PROTOCOL_VERSION = 1;
/**
 * In the reply's `features`: a window that names no session is never put in a private or an archived
 * one. A client without it cannot tell which session it was given.
 */
export const PICKS_ORDINARY = "picks-ordinary-sessions";
/**
 * True in the authentication request of a client that opens its own session by name when it comes back
 * and can read the private mark in a session list. A runtime that does not know it ignores it.
 */
export const NAMES_SESSION = "namesSession";

/** The runtime will not work in the folder a window named; the error's message is for the person. */
export const FOLDER_REFUSED = -32013;
/** Why a runtime closes the connection of a client whose credential it does not accept. */
export const CREDENTIAL_REFUSED = "credential";
/** Starts the instance id of a window a person looks at; its queue waits while none is attached. */
export const INTERFACE_CLIENT_PREFIX = "ui:";

interface PrivateStreamReader {
  push(chunk: Uint8Array): Promise<void>;
  finish(): Promise<void>;
}

function append(left: Uint8Array, right: Uint8Array): Uint8Array {
  const frame = new Uint8Array(left.byteLength + right.byteLength);
  frame.set(left);
  frame.set(right, left.byteLength);
  return frame;
}

/** Split bounded LF-delimited frames without treating partial input as a message. */
export function createPrivateStreamReader(
  onFrame: (frame: Uint8Array) => void | Promise<void>,
): PrivateStreamReader {
  let partial: Uint8Array = new Uint8Array(0);
  let work = Promise.resolve();
  let finished = false;

  return {
    push(chunk): Promise<void> {
      if (finished) return Promise.reject(new Error("private stream is finished"));
      work = work.then(async () => {
        let offset = 0;
        while (offset < chunk.byteLength) {
          const newline = chunk.indexOf(0x0a, offset);
          const end = newline < 0 ? chunk.byteLength : newline + 1;
          const nextLength = partial.byteLength + end - offset;
          if (nextLength > MAX_CONTROL_FRAME_BYTES) {
            throw new Error("private stream frame exceeds the configured bound");
          }
          const bytes = chunk.subarray(offset, end);
          if (newline < 0) {
            partial = append(partial, bytes);
            return undefined;
          }
          const frame = append(partial, bytes);
          partial = new Uint8Array(0);
          await onFrame(frame);
          offset = end;
        }
        return undefined;
      });
      return work;
    },
    finish(): Promise<void> {
      if (finished) return work;
      finished = true;
      work = work.then(() => {
        if (partial.byteLength > 0) throw new Error("private stream ended with a partial frame");
        return undefined;
      });
      return work;
    },
  };
}
