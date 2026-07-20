/**
 * jardopi-mysql/tunnel — the SSH tunnelling path db.ts was designed for.
 *
 * A connection whose config carries `ssh:` metadata (imported from MySQL
 * Workbench "TCP/IP over SSH" entries) cannot be reached directly — its DB host
 * is only routable through the bastion, which is why a direct connect dies with
 * EHOSTUNREACH while Workbench works. This module opens one SSH connection per
 * query (matching db.ts's no-pooling rule), forwards a stream to the DB
 * host/port, and hands that stream to mysql2 — no local listening port is ever
 * opened.
 *
 * Security posture:
 *  - Host keys are verified against `~/.ssh/known_hosts` (plain and `|1|`
 *    hashed entries, `[host]:port` forms included) and FAIL CLOSED: an absent
 *    entry refuses with a "ssh once to trust it" instruction, a mismatching
 *    key refuses loudly. There is no accept-on-first-use.
 *  - Auth material: the connection's resolved `ssh.keyFile` (read at connect
 *    time, never cached), the keychain SSH password (`<name>#ssh`), and the
 *    running ssh-agent (`SSH_AUTH_SOCK`) — whichever are present. Nothing here
 *    reads `~/.ssh/config`; the bastion host/user/key come from the imported
 *    metadata, exactly the fields Workbench itself uses.
 *
 * `TunnelOpener` is injectable so tests never open a socket (matches the
 * `Runner` pattern in db.ts).
 */
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import type { Duplex } from "node:stream";

/** Everything needed to reach the bastion. Assembled by `prepare()` in
 * index.ts (which resolves the key path and fetches the keychain SSH secret);
 * this module never touches the credential store itself. */
export type TunnelAuth = {
  readonly host: string;
  readonly port?: number | undefined;
  readonly user?: string | undefined;
  /** Resolved private-key path (keyDir fallback already applied). */
  readonly keyPath?: string | undefined;
  /** SSH password from the keychain (`<name>#ssh`), when one is stored. */
  readonly password?: string | undefined;
};

/** An open forwarded stream plus the handle that tears the SSH client down. */
export type Tunnel = {
  readonly stream: Duplex;
  close(): void;
};

/** Opens a tunnel to `target` through `auth.host`. Injectable for tests.
 * Aborting `signal` during the handshake tears the SSH client down and
 * rejects with "cancelled". */
export type TunnelOpener = (
  auth: TunnelAuth,
  target: { readonly host: string; readonly port: number },
  readyTimeoutMs: number,
  signal?: AbortSignal,
) => Promise<Tunnel>;

/**
 * Split a Workbench `sshHost` value into host and optional port: Workbench
 * routinely stores `bastion.example.com:22` in one field. A lone trailing
 * `:digits` is a port; anything else (including IPv6 colons) is left as a bare
 * host.
 */
export function splitSshHost(raw: string): { host: string; port?: number } {
  const match = /^(.+):(\d{1,5})$/.exec(raw);
  if (match === null) return { host: raw };
  const host = match[1];
  const port = Number(match[2]);
  // An IPv6 literal has multiple colons; refuse to misread its tail as a port.
  if (host === undefined || host.includes(":") || port < 1 || port > 65535) return { host: raw };
  return { host, port };
}

/**
 * Verdict of checking one host key against known_hosts content:
 * `match` (a line fully vouches), `mismatch` (the host is known under this key
 * type but with a DIFFERENT key — refuse loudly), `absent` (no entry).
 */
export type HostKeyVerdict = "match" | "mismatch" | "absent";

/** The key-type string embedded at the head of an SSH public-key blob
 * (uint32 length + ascii type, e.g. `ssh-ed25519`). */
function keyTypeOf(blob: Buffer): string | undefined {
  if (blob.length < 4) return undefined;
  const len = blob.readUInt32BE(0);
  if (len <= 0 || len > 64 || blob.length < 4 + len) return undefined;
  return blob.subarray(4, 4 + len).toString("latin1");
}

/** Does one known_hosts host token cover `hostPattern`? Handles plain names
 * (case-insensitive) and `|1|salt|hmac` hashed tokens. Wildcard patterns are
 * deliberately not matched (treated as non-covering, never as a match). */
function hostTokenCovers(token: string, hostPattern: string): boolean {
  if (token.startsWith("|1|")) {
    const parts = token.split("|");
    const salt = parts[2];
    const digest = parts[3];
    if (salt === undefined || digest === undefined) return false;
    try {
      const computed = createHmac("sha1", Buffer.from(salt, "base64"))
        .update(hostPattern)
        .digest("base64");
      return computed === digest;
    } catch {
      return false;
    }
  }
  if (token.includes("*") || token.includes("?")) return false;
  return token.toLowerCase() === hostPattern.toLowerCase();
}

/**
 * Check `keyBlob` for `host`:`port` against known_hosts `content`. Pure —
 * content is injected so tests never read the real file. OpenSSH semantics for
 * the cases that matter: any fully-matching line wins; a `@revoked` marker for
 * a matching key is a mismatch; other markers (`@cert-authority`) are skipped.
 */
export function hostKeyStatus(
  content: string,
  host: string,
  port: number,
  keyBlob: Buffer,
): HostKeyVerdict {
  const hostPattern = port === 22 ? host : `[${host}]:${port}`;
  const keyType = keyTypeOf(keyBlob);
  const keyB64 = keyBlob.toString("base64");
  if (keyType === undefined) return "absent";
  let sawSameType = false;
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    let fields = line.split(/\s+/);
    let revoked = false;
    const first = fields[0];
    if (first !== undefined && first.startsWith("@")) {
      if (first === "@revoked") revoked = true;
      else continue; // @cert-authority — not a plain host key line.
      fields = fields.slice(1);
    }
    const [hosts, type, b64] = fields;
    if (hosts === undefined || type === undefined || b64 === undefined) continue;
    if (type !== keyType) continue;
    if (!hosts.split(",").some((token) => hostTokenCovers(token, hostPattern))) continue;
    if (b64 === keyB64) return revoked ? "mismatch" : "match";
    sawSameType = true;
  }
  return sawSameType ? "mismatch" : "absent";
}

// --- the live opener ---------------------------------------------------------

/** Minimal structural view of ssh2's Client — local types instead of a types
 * dependency, mirroring the Mysql2Module pattern in db.ts. */
type Ssh2Client = {
  on(event: "ready", listener: () => void): Ssh2Client;
  on(event: "error", listener: (error: Error) => void): Ssh2Client;
  forwardOut(
    srcIP: string,
    srcPort: number,
    dstIP: string,
    dstPort: number,
    callback: (error: Error | undefined, stream: Duplex) => void,
  ): void;
  connect(config: Record<string, unknown>): void;
  end(): void;
};

type Ssh2Module = { Client: new () => Ssh2Client };

async function loadSsh2(): Promise<Ssh2Module> {
  const mod = (await import("ssh2")) as unknown as Ssh2Module & { default?: Ssh2Module };
  return mod.default?.Client !== undefined ? mod.default : mod;
}

/** known_hosts content, or undefined when the file does not exist. */
function readKnownHosts(): string | undefined {
  try {
    return readFileSync(join(homedir(), ".ssh", "known_hosts"), "utf8");
  } catch {
    return undefined;
  }
}

/** The real opener: one ssh2 Client, host key verified fail-closed, one
 * forwarded stream. Closing the tunnel ends the SSH connection; the stream
 * closing on its own (mysql2 finished) also ends it. */
export const liveTunnel: TunnelOpener = async (auth, target, readyTimeoutMs, signal) => {
  const { Client } = await loadSsh2();
  if (signal?.aborted) throw new Error("cancelled");
  const knownHosts = readKnownHosts();
  const sshPort = auth.port ?? 22;

  let privateKey: Buffer | undefined;
  if (auth.keyPath !== undefined) {
    try {
      privateKey = readFileSync(auth.keyPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `SSH key for the tunnel could not be read (${auth.keyPath}): ${message}. ` +
          `Fix the path via /mysql ("SSH key directory") or re-import the connection.`,
        { cause: error },
      );
    }
  }

  // The verifier is sync and boolean-only; stash the reason so the resulting
  // ssh2 "handshake failed" error can be rewritten into an actionable message.
  let hostKeyProblem: string | undefined;
  const hostVerifier = (keyBlob: Buffer): boolean => {
    const verdict =
      knownHosts === undefined ? "absent" : hostKeyStatus(knownHosts, auth.host, sshPort, keyBlob);
    if (verdict === "match") return true;
    hostKeyProblem =
      verdict === "mismatch"
        ? `HOST KEY MISMATCH for ${auth.host}: the server's key differs from ~/.ssh/known_hosts. ` +
          `This can indicate interception — verify the host before trusting it again.`
        : `${auth.host} is not in ~/.ssh/known_hosts. Run \`ssh ${
            auth.user !== undefined ? `${auth.user}@` : ""
          }${auth.host}\` once to review and trust its host key, then retry.`;
    return false;
  };

  return await new Promise<Tunnel>((resolve, reject) => {
    const client = new Client();
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      client.end();
      reject(new Error("cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = (): void => {
      settled = true;
      signal?.removeEventListener("abort", onAbort);
    };
    client.on("ready", () => {
      client.forwardOut("127.0.0.1", 0, target.host, target.port, (error, stream) => {
        if (settled) return;
        settle();
        if (error !== undefined) {
          client.end();
          reject(
            new Error(
              `SSH tunnel to ${target.host}:${target.port} via ${auth.host} failed: ${error.message}`,
            ),
          );
          return;
        }
        stream.on("close", () => client.end());
        resolve({ stream, close: () => client.end() });
      });
    });
    client.on("error", (error) => {
      if (settled) return;
      settle();
      reject(
        new Error(hostKeyProblem ?? `SSH connection to ${auth.host} failed: ${error.message}`),
      );
    });
    client.connect({
      host: auth.host,
      port: sshPort,
      username: auth.user ?? userInfo().username,
      readyTimeout: readyTimeoutMs,
      hostVerifier,
      ...(privateKey !== undefined ? { privateKey } : {}),
      ...(auth.password !== undefined ? { password: auth.password } : {}),
      ...(process.env["SSH_AUTH_SOCK"] !== undefined
        ? { agent: process.env["SSH_AUTH_SOCK"] }
        : {}),
    });
  });
};
