import { isAbsolute, resolve } from "node:path";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type {
  SessionPackResult,
  SessionUnpackResult,
} from "../../../../packages/protocol/src/session-pack.ts";
import { failure } from "./control.ts";

export type { SessionPackResult, SessionUnpackResult };

/** The settings a pack is made under: whether referenced files go in, and the size limit in bytes. */
export interface PackOptions {
  readonly includeFiles: boolean;
  readonly maxBytes: number;
}

export type PackOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

/**
 * Session packs: a session written to one file, and a file read back into a new session. A
 * relative path is taken from `cwd`. `inspect` imports nothing; only `unpack` does.
 */
export interface PackControl {
  pack(
    sessionId: string,
    path: string,
    options: PackOptions,
  ): Promise<PackOutcome<SessionPackResult>>;
  inspect(path: string, options: PackOptions): Promise<PackOutcome<SessionUnpackResult>>;
  unpack(path: string, options: PackOptions): Promise<PackOutcome<SessionUnpackResult>>;
  /** Copies a conversation file of another product into a new session; the file is only read. */
  importHistory(path: string, options: PackOptions): Promise<PackOutcome<SessionUnpackResult>>;
}

async function run<T>(body: () => Promise<T>): Promise<PackOutcome<T>> {
  try {
    return { ok: true, value: await body() };
  } catch (error) {
    return failure(error);
  }
}

export function packControl(peer: RemoteProfilePeer, cwd: () => string): PackControl | undefined {
  const pack = peer.packSession?.bind(peer);
  const unpack = peer.unpackSession?.bind(peer);
  if (pack === undefined || unpack === undefined) return undefined;
  const absolute = (path: string): string => (isAbsolute(path) ? path : resolve(cwd(), path));
  return {
    pack: (sessionId, path, options) =>
      run(() => pack({ sessionId, path: absolute(path), ...options })),
    inspect: (path, options) =>
      run(() => unpack({ path: absolute(path), maxBytes: options.maxBytes, apply: false })),
    unpack: (path, options) =>
      run(() => unpack({ path: absolute(path), maxBytes: options.maxBytes, apply: true })),
    importHistory: (path, options) =>
      run(() =>
        unpack({ path: absolute(path), maxBytes: options.maxBytes, apply: true, history: true }),
      ),
  };
}
