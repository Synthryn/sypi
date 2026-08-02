/**
 * sypi-core/natives — probes native dependencies by behavior and declares fallbacks.
 * Import success is not evidence: a well-known N-API SQLite binding imported
 * cleanly under Bun and then aborted the process on its first query. So every
 * entry here carries a probe that performs the dependency's actual job, and
 * every probe records the behaviour it ran rather than the module it loaded.
 *
 * Three outcomes, and the distinction is the point. `ok` means the dependency
 * did the work. `degraded` means the dependency is fine but the host cannot
 * supply what it needs — a headless session has no keychain to unlock, a
 * sandbox has no pty to allocate — and the declared fallback takes over.
 * `failed` means the dependency itself did not work on this runtime.
 */
import { createServer, type Server, type Socket } from "node:net";
import { platform } from "node:os";
import { setNativeSelectionStatusProvider } from "@synthryn/sypi-coding-agent";
import * as sqliteRuntime from "../packages/coding-agent/src/core/sqlite.ts";
import { CredentialStoreUnavailableError, keyringStore } from "#sypi/credential-store";

export const { openSqlite, sqliteVecLibrary } = sqliteRuntime;
/** How a dependency reaches the machine. */
export type NativeKind = "addon" | "loadable-library" | "runtime-builtin" | "pure-js";

/** What the product does instead when a dependency is unavailable. */
export type FallbackStrategy = "pure-js" | "subprocess" | "feature-disabled" | "none";

export interface NativeDependency {
  readonly id: string;
  /** The user-facing capability that rests on it. */
  readonly powers: string;
  readonly kind: NativeKind;
  readonly fallback: FallbackStrategy;
  /** What the user gets instead, in one clause. */
  readonly fallbackEffect: string;
}

export type ProbeStatus = "ok" | "degraded" | "failed";

export interface NativeProbe {
  readonly id: string;
  readonly status: ProbeStatus;
  /** The behaviour the probe ran. Never "it imported". */
  readonly exercised: string;
  /** Error text, or the observation that qualifies the status. */
  readonly detail?: string;
}

export type NativeProbeRunner = (id: string) => Promise<NativeProbe>;

/**
 * Every native dependency the product carries, with its decided fallback.
 * `pure-js` and `none` entries are listed too: a dependency believed to have no
 * native code still gets probed, because that belief is worth re-testing on
 * every runtime and platform rather than asserted once.
 */
export const NATIVE_DEPENDENCIES: readonly NativeDependency[] = [
  {
    id: "keyring",
    powers: "passwords in the OS credential store",
    kind: "addon",
    fallback: "feature-disabled",
    fallbackEffect: "connections that need a stored password refuse, and say why",
  },
  {
    id: "sqlite",
    powers: "on-disk stores",
    kind: "runtime-builtin",
    fallback: "feature-disabled",
    fallbackEffect: "stores that need a database refuse to open",
  },
  {
    id: "sqlite-vec",
    powers: "vector search over saved notes",
    kind: "loadable-library",
    fallback: "pure-js",
    fallbackEffect: "notes are searched in memory and are not kept between sessions",
  },
  {
    id: "onnxruntime",
    powers: "on-device embeddings",
    kind: "addon",
    fallback: "feature-disabled",
    fallbackEffect: "note capture and recall are off until an embedder is available",
  },
  {
    id: "mysql2",
    powers: "read-only database queries",
    kind: "pure-js",
    fallback: "none",
    fallbackEffect: "no fallback is needed - the driver carries no native code",
  },
  {
    id: "ssh2",
    powers: "tunnelled database connections",
    kind: "pure-js",
    fallback: "none",
    fallbackEffect: "no fallback is needed - the client carries no native code",
  },
  {
    id: "node-pty",
    powers: "terminal capture in the benchmark harness",
    kind: "addon",
    fallback: "feature-disabled",
    fallbackEffect: "the harness cannot run; nothing the shipped product does is affected",
  },
];

export function nativeDependency(id: string): NativeDependency | undefined {
  return NATIVE_DEPENDENCIES.find((entry) => entry.id === id);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One line that states what happened and the next action. */
export function degradationNotice(probe: NativeProbe): string | undefined {
  if (probe.status === "ok") return undefined;
  const dep = nativeDependency(probe.id);
  if (dep === undefined) return undefined;
  return `natives: ${dep.powers} unavailable - ${dep.fallbackEffect}`;
}

// --- probes --------------------------------------------------------

/**
 * Store, read back and delete a throwaway secret. macOS refuses the keychain
 * outright without a GUI login session and Linux without a running Secret
 * Service, which is the host's answer rather than the binding's — hence
 * degraded, and hence the delete runs even when the read did not.
 */
async function probeKeyring(): Promise<NativeProbe> {
  const id = "keyring";
  const exercised = "stored, read back and deleted a throwaway secret";
  // The same switch the auth backend reads: reading the platform store can put
  // a modal prompt in front of someone who is not there to answer it, so a
  // context that has opted out is never made to answer one by a probe.
  if (process.env["SYPI_CREDENTIAL_STORE"] === "file") {
    return { id, status: "degraded", exercised, detail: "the platform store is switched off here" };
  }
  const store = keyringStore();
  const service = "sypi-native-probe";
  const account = `probe-${process.pid}-${Date.now()}`;
  try {
    await store.set(service, account, "probe-secret");
    const read = await store.get(service, account);
    const removed = await store.delete(service, account);
    if (read !== "probe-secret") {
      return { id, status: "failed", exercised, detail: `read back ${String(read)}` };
    }
    return removed
      ? { id, status: "ok", exercised }
      : { id, status: "failed", exercised, detail: "the secret survived deletion" };
  } catch (error) {
    await store.delete(service, account).catch(() => false);
    if (error instanceof CredentialStoreUnavailableError) {
      return { id, status: "degraded", exercised, detail: message(error) };
    }
    return { id, status: "failed", exercised, detail: message(error) };
  }
}

async function probeSqlite(): Promise<NativeProbe> {
  const id = "sqlite";
  const exercised = "created a table, wrote a row and read it back in memory";
  try {
    const handle = await openSqlite(":memory:");
    try {
      handle.db.exec("create table probe(a integer, b text)");
      handle.db.prepare("insert into probe(a, b) values (?, ?)").run(7, "seven");
      const row = handle.db.prepare("select a, b from probe").get();
      const ok = row?.["a"] === 7 && row["b"] === "seven";
      const detail = `${handle.runtime}, extensions ${handle.extensions ? "on" : "off"}`;
      return ok
        ? { id, status: "ok", exercised, detail }
        : { id, status: "failed", exercised, detail: `read back ${JSON.stringify(row)}` };
    } finally {
      handle.db.close();
    }
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error) };
  }
}

function blob(values: readonly number[]): Uint8Array {
  return new Uint8Array(Float32Array.from(values).buffer);
}

/** Two orthogonal vectors, then a nearest-neighbour query that must rank the
 * matching one first — the extension is doing the distance work, not JavaScript. */
async function probeSqliteVec(): Promise<NativeProbe> {
  const id = "sqlite-vec";
  const exercised = "loaded vec0, indexed two vectors and ranked a nearest-neighbour query";
  try {
    const handle = await openSqlite(":memory:");
    try {
      if (!handle.extensions) {
        return {
          id,
          status: "degraded",
          exercised,
          detail: `${handle.runtime} on ${platform()} cannot load extensions`,
        };
      }
      const library = await sqliteVecLibrary();
      if (library === undefined) {
        return { id, status: "degraded", exercised, detail: "vec0 is not on this machine" };
      }
      handle.db.loadExtension(library);
      handle.db.exec(
        "create virtual table probe using vec0(embedding float[4] distance_metric=cosine)",
      );
      const insert = handle.db.prepare("insert into probe(rowid, embedding) values (?, ?)");
      insert.run(1n, blob([1, 0, 0, 0]));
      insert.run(2n, blob([0, 1, 0, 0]));
      const hits = handle.db
        .prepare("select rowid from probe where embedding match ? and k = ? order by distance")
        .all(blob([1, 0, 0, 0]), 2);
      const first = hits[0]?.["rowid"];
      const ok = hits.length === 2 && Number(first) === 1;
      return ok
        ? { id, status: "ok", exercised, detail: handle.runtime }
        : { id, status: "failed", exercised, detail: `ranked ${JSON.stringify(hits)}` };
    } finally {
      handle.db.close();
    }
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error) };
  }
}

/**
 * Push a deliberately invalid model through the session loader. The value is
 * the shape of the answer: the native runtime must reject it back into
 * JavaScript, because the failure this guards against is a native layer that
 * aborts the process instead. A real inference needs a model download and is
 * therefore not exercised here.
 */
async function probeOnnxRuntime(): Promise<NativeProbe> {
  const id = "onnxruntime";
  const exercised = "called the native session loader and required it to reject a bad model in JS";
  try {
    const mod: unknown = await import("onnxruntime-node");
    const runtime = ((mod as { default?: unknown }).default ?? mod) as {
      InferenceSession?: { create?: (bytes: Uint8Array) => Promise<unknown> };
    };
    const create = runtime.InferenceSession?.create;
    if (typeof create !== "function") {
      return { id, status: "failed", exercised, detail: "no InferenceSession.create" };
    }
    try {
      await create(new Uint8Array([0, 1, 2, 3]));
      return { id, status: "failed", exercised, detail: "a malformed model was accepted" };
    } catch (error) {
      return { id, status: "ok", exercised, detail: message(error).slice(0, 160) };
    }
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error).slice(0, 400) };
  }
}

/** A server socket that answers once and closes, so no probe leaves a listener. */
function onceServer(reply: (socket: Socket) => void): Promise<{ port: number; server: Server }> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      reply(socket);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("the probe server reported no port"));
        return;
      }
      resolve({ port: address.port, server });
    });
  });
}

/** MySQL error packet: 3-byte length, sequence, 0xff, error number, SQL state. */
function mysqlErrorPacket(errorNumber: number, sqlState: string, text: string): Buffer {
  const payload = Buffer.concat([
    Buffer.from([0xff, errorNumber & 0xff, (errorNumber >> 8) & 0xff]),
    Buffer.from(`#${sqlState}`, "ascii"),
    Buffer.from(text, "ascii"),
  ]);
  const header = Buffer.alloc(4);
  header.writeUIntLE(payload.length, 0, 3);
  return Buffer.concat([header, payload]);
}

/**
 * Answer a real connection attempt with a real protocol packet and require the
 * driver to decode it. That is the packet reader doing its job, which a
 * connection to a closed port would not have proved.
 */
async function probeMysql2(): Promise<NativeProbe> {
  const id = "mysql2";
  const exercised = "decoded a server error packet off a live socket";
  const { port, server } = await onceServer((socket) => {
    socket.end(mysqlErrorPacket(1045, "28000", "probe refusal"));
  });
  try {
    const mod: unknown = await import("mysql2/promise");
    const connect = (mod as { createConnection?: (config: unknown) => Promise<unknown> })
      .createConnection;
    if (typeof connect !== "function") {
      return { id, status: "failed", exercised, detail: "no createConnection" };
    }
    try {
      await connect({ host: "127.0.0.1", port, user: "probe", connectTimeout: 5_000 });
      return { id, status: "failed", exercised, detail: "the refusal packet was not raised" };
    } catch (error) {
      const code = (error as { errno?: unknown }).errno;
      return code === 1045
        ? { id, status: "ok", exercised, detail: message(error) }
        : { id, status: "failed", exercised, detail: `errno ${String(code)}: ${message(error)}` };
    }
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error) };
  } finally {
    server.close();
  }
}

interface Ssh2Module {
  Server: new (
    config: { hostKeys: readonly string[] },
    listener: (client: Ssh2ServerClient) => void,
  ) => {
    listen(port: number, host: string, callback: () => void): void;
    address(): { port: number } | null;
    close(): void;
  };
  Client: new () => Ssh2Client;
  utils: { generateKeyPairSync(type: string): { private: string } };
}

interface Ssh2ServerClient {
  on(event: "authentication", listener: (ctx: { accept(): void }) => void): void;
  on(event: "ready", listener: () => void): void;
  on(
    event: "tcpip",
    listener: (
      accept: () => {
        on(e: "data", l: (d: Buffer) => void): void;
        write(d: string): void;
        end(): void;
      },
    ) => void,
  ): void;
  on(event: "error", listener: (error: Error) => void): void;
}

interface Ssh2Stream {
  on(event: "data", listener: (chunk: Buffer) => void): void;
  write(data: string): void;
  end(): void;
}

interface Ssh2Client {
  on(event: "ready" | "error", listener: (error?: Error) => void): void;
  forwardOut(
    srcHost: string,
    srcPort: number,
    dstHost: string,
    dstPort: number,
    callback: (error: Error | undefined, stream: Ssh2Stream) => void,
  ): void;
  connect(config: Record<string, unknown>): void;
  end(): void;
}

/**
 * A whole SSH session against a server in this same process: key exchange,
 * authentication, and a forwarded channel carrying bytes both ways. That
 * forwarded channel is exactly how a tunnelled database connection is made, so
 * this proves the code path the product actually depends on.
 */
async function probeSsh2(): Promise<NativeProbe> {
  const id = "ssh2";
  const exercised = "completed a loopback handshake and echoed bytes through a forwarded channel";
  let mod: Ssh2Module;
  try {
    const loaded: unknown = await import("ssh2");
    mod = ((loaded as { default?: unknown }).default ?? loaded) as Ssh2Module satisfies Ssh2Module;
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error) };
  }
  const hostKey = mod.utils.generateKeyPairSync("ed25519").private;
  const server = new mod.Server({ hostKeys: [hostKey] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    client.on("ready", () => {
      client.on("tcpip", (accept) => {
        const channel = accept();
        channel.on("data", (data) => channel.write(`echo:${data.toString("utf8")}`));
      });
    });
  });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address === null) reject(new Error("the ssh probe server reported no port"));
        else resolve(address.port);
      });
    });
    const client = new mod.Client();
    const reply = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the ssh probe timed out")), 15_000);
      client.on("error", (error) => {
        clearTimeout(timer);
        reject(error ?? new Error("ssh client error"));
      });
      client.on("ready", () => {
        client.forwardOut("127.0.0.1", 0, "127.0.0.1", 3306, (error, stream) => {
          if (error !== undefined && error !== null) {
            clearTimeout(timer);
            reject(error);
            return;
          }
          stream.on("data", (chunk) => {
            clearTimeout(timer);
            resolve(chunk.toString("utf8"));
          });
          stream.write("ping");
        });
      });
      client.connect({
        host: "127.0.0.1",
        port,
        username: "probe",
        password: "probe",
        hostVerifier: () => true,
      });
    });
    client.end();
    return reply === "echo:ping"
      ? { id, status: "ok", exercised }
      : { id, status: "failed", exercised, detail: `channel returned ${JSON.stringify(reply)}` };
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error) };
  } finally {
    server.close();
  }
}

interface PtyModule {
  spawn(
    file: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ): {
    onData(listener: (data: string) => void): void;
    onExit(listener: () => void): void;
    write(data: string): void;
    kill(): void;
  };
}

/**
 * Allocate a pty and read a child's output back through it. A sandbox that
 * refuses `posix_spawn` is the host's restriction, not the addon's, so that
 * answer is degraded — the harness this powers is not part of the product.
 */
async function probeNodePty(): Promise<NativeProbe> {
  const id = "node-pty";
  const exercised = "allocated a pty and read a child process's output through it";
  if (platform() === "win32") {
    return { id, status: "degraded", exercised, detail: "the probe's echo command is POSIX-only" };
  }
  try {
    const loaded: unknown = await import("node-pty");
    const pty = ((loaded as { default?: unknown }).default ?? loaded) as PtyModule;
    const child = pty.spawn(
      "/bin/sh",
      ["-c", 'IFS= read -r marker; printf "child:%s\\n" "$marker"'],
      {
        name: "xterm-color",
        cols: 80,
        rows: 24,
        cwd: process.cwd(),
        env: process.env,
      },
    );
    const result = await new Promise<{ output: string; writeError: string | undefined }>(
      (resolve) => {
        const finish = (value: { output: string; writeError: string | undefined }): void =>
          resolve(value);
        let seen = "";
        // Killing the child on timeout still fires onExit — settle exactly once.
        let settled = false;
        let input: ReturnType<typeof setImmediate> | undefined;
        let writeError: string | undefined;
        const settle = (): void => {
          if (settled) return;
          settled = true;
          if (input !== undefined) clearImmediate(input);
          finish({ output: seen, writeError });
        };
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch (error) {
            writeError = message(error);
          }
          settle();
        }, 10_000);
        child.onData((data) => (seen += data));
        child.onExit(() => {
          clearTimeout(timer);
          settle();
        });
        input = setImmediate(() => {
          if (settled) return;
          try {
            child.write("pty-probe\r");
          } catch (error) {
            writeError = message(error);
            settle();
          }
        });
      },
    );
    if (result.writeError !== undefined) {
      return {
        id,
        status: "failed",
        exercised,
        detail: `could not write probe input: ${result.writeError}`,
      };
    }
    return result.output.includes("child:pty-probe")
      ? { id, status: "ok", exercised }
      : {
          id,
          status: "failed",
          exercised,
          detail: `read ${JSON.stringify(result.output.slice(0, 80))}`,
        };
  } catch (error) {
    const text = message(error);
    const hostRefused = /spawn|openpty|ptmx|permission|operation not permitted/i.test(text);
    return { id, status: hostRefused ? "degraded" : "failed", exercised, detail: text };
  }
}

const PROBES: Readonly<Record<string, () => Promise<NativeProbe>>> = {
  keyring: probeKeyring,
  sqlite: probeSqlite,
  "sqlite-vec": probeSqliteVec,
  onnxruntime: probeOnnxRuntime,
  mysql2: probeMysql2,
  ssh2: probeSsh2,
  "node-pty": probeNodePty,
};

export async function probeNative(id: string): Promise<NativeProbe> {
  const probe = PROBES[id];
  if (probe === undefined) throw new Error(`no probe is registered for '${id}'`);
  return probe();
}

/** Run every probe in declaration order, one at a time so results never race. */
export async function probeNatives(): Promise<NativeProbe[]> {
  const results: NativeProbe[] = [];
  for (const dependency of NATIVE_DEPENDENCIES) results.push(await probeNative(dependency.id));
  return results;
}

// --- selection -----------------------------------------------------

/** The answer a caller acts on: use the real path, or the declared fallback. */
export interface NativeSelection {
  readonly probe: NativeProbe;
  /** True when the dependency did its job here; false selects the fallback. */
  readonly available: boolean;
  /** The user-facing line to show when the fallback is selected. */
  readonly notice?: string;
}

const selections = new Map<string, Promise<NativeSelection>>();
const observedSelections = new Map<string, NativeSelection>();

/** A settled runtime choice, for a diagnostics surface that must not re-probe. */
export interface NativeSelectionReport {
  readonly id: string;
  readonly status: ProbeStatus;
  /** The real dependency, or the declared fallback layer that answered. */
  readonly layer: "native" | FallbackStrategy;
  readonly detail?: string;
}

function observeSelection(
  id: string,
  selection: Promise<NativeSelection>,
): Promise<NativeSelection> {
  void selection.then((settled) => {
    observedSelections.set(id, settled);
    return undefined;
  });
  return selection;
}

function runSelection(id: string, runProbe: NativeProbeRunner): Promise<NativeSelection> {
  return (async (): Promise<NativeSelection> => {
    let probe: NativeProbe;
    try {
      probe = await runProbe(id);
    } catch (error) {
      probe = { id, status: "failed", exercised: "the probe itself", detail: message(error) };
    }
    if (probe.status === "ok") return { probe, available: true };
    const notice = degradationNotice(probe);
    return notice === undefined ? { probe, available: false } : { probe, available: false, notice };
  })();
}

/**
 * Probe once per process and remember the answer, so every caller choosing
 * between the real path and the declared fallback chooses the same way. Never
 * rejects: a probe that itself blows up reads as `failed`, which selects the
 * fallback — the crash this seam exists to prevent.
 */
export function selectNative(
  id: string,
  runProbe: NativeProbeRunner = probeNative,
): Promise<NativeSelection> {
  if (nativeDependency(id) === undefined) {
    throw new Error(`no native dependency is registered as '${id}'`);
  }
  if (runProbe !== probeNative) return observeSelection(id, runSelection(id, runProbe));
  let selection = selections.get(id);
  if (selection === undefined) {
    selection = runSelection(id, probeNative);
    selections.set(id, selection);
  }
  return observeSelection(id, selection);
}

/**
 * Runtime fallback choices already made in this process, in declaration order.
 * This never triggers a probe: diagnostics must report the layer that actually
 * answered a request, not change process capabilities by asking again.
 */
export function nativeSelectionReports(): readonly NativeSelectionReport[] {
  const reports: NativeSelectionReport[] = [];
  for (const dependency of NATIVE_DEPENDENCIES) {
    const selection = observedSelections.get(dependency.id);
    if (selection === undefined) continue;
    reports.push({
      id: dependency.id,
      status: selection.probe.status,
      layer: selection.available ? "native" : dependency.fallback,
      ...(selection.probe.detail === undefined ? {} : { detail: selection.probe.detail }),
    });
  }
  return reports;
}
/** Forget remembered selections, so tests can re-probe under changed conditions. */
export function resetNativeSelections(): void {
  selections.clear();
  observedSelections.clear();
}
setNativeSelectionStatusProvider(nativeSelectionReports);
