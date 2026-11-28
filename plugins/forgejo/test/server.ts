import { createServer, type Server } from "node:http";
import { once } from "node:events";

export interface Reply {
  readonly status: number;
  readonly body: string;
  readonly type?: string;
}
export interface Seen {
  readonly method: string;
  /** Path and query, as the plugin asked. */
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}
export type Route = Reply | ((seen: Seen) => Reply);

/** A fake Forgejo on loopback: canned answers by `METHOD /path?query`, every request recorded. */
export interface FakeForgejo {
  readonly origin: string;
  readonly seen: Seen[];
  readonly routes: Record<string, Route>;
  close(): Promise<void>;
}

export const json = (value: unknown, status = 200): Reply => ({
  status,
  body: JSON.stringify(value),
  type: "application/json",
});

export async function fakeForgejo(routes: Record<string, Route>): Promise<FakeForgejo> {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const entry = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body };
      seen.push(entry);
      const route = routes[`${entry.method} ${entry.path}`];
      const reply: Reply =
        typeof route === "function"
          ? route(entry)
          : (route ?? json({ message: "no such route in the fixture", url: entry.path }, 404));
      res.writeHead(reply.status, { "content-type": reply.type ?? "text/plain" });
      res.end(reply.body);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    seen,
    routes,
    close: () => new Promise((done) => server.close(() => done())),
  };
}
