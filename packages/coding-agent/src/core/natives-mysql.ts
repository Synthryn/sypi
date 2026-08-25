import { createServer, type Server, type Socket } from "node:net";

type ProbeStatus = "ok" | "degraded" | "failed";

interface NativeProbe {
  readonly id: string;
  readonly status: ProbeStatus;
  readonly exercised: string;
  readonly detail?: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
export async function probeMysql2(): Promise<NativeProbe> {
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
