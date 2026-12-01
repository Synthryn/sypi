import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Refusal, type Spec } from "./spec.ts";
import { answer, type Answer } from "./answer.ts";
import type { Configuration } from "./config.ts";
import { random } from "./generate.ts";
import type { Override, OverrideFile } from "./overrides.ts";
import { knowsPath, match, routesOf, serverPrefix, type Route } from "./routes.ts";

/** One request the server answered. Bodies and headers are as stored: clipped, credentials hidden. */
export interface Logged {
  readonly id: number;
  readonly at: number;
  readonly method: string;
  /** Path and query as sent. */
  readonly path: string;
  readonly status: number;
  readonly ms: number;
  /** The route's key (`GET /pets/{id}`), or "" when nothing matched. */
  readonly route: string;
  /** The answer is an injected error, not the route's response. */
  readonly injected: boolean;
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly requestBody: string;
  readonly responseHeaders: Readonly<Record<string, string>>;
  readonly responseBody: string;
}

/** What the server tells whoever watches it (the Jobs tray feed). */
export interface Hooks {
  readonly output: (text: string) => void;
  readonly end: (status: "exited" | "cancelled", code: number | null) => void;
}

export interface Start {
  readonly spec: Spec;
  readonly config: Configuration;
  readonly overrides: OverrideFile;
  readonly hooks: Hooks;
}

/** A request body larger than this is cut (the log keeps less still). */
const MAX_BODY = 1_048_576;
const SECRET = /authorization|cookie|token|secret|api[-_]?key|password/iu;

const headWithEllipsis = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit)}…` : value;

function headersOf(source: Readonly<Record<string, string | string[] | undefined>>) {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    out[name] = SECRET.test(name) ? "[redacted]" : [value].flat().join(", ");
  }
  return out;
}

const json = (status: number, value: unknown): Answer => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify(value),
});

/** The mock HTTP server: routes from a spec, answers from examples or schemas, a log of what it served. */
export class MockServer {
  /** Newest last. */
  readonly log: Logged[] = [];
  spec: Spec | undefined;
  url: string | undefined;
  /** Read again for each request, so a settings change (latency, errors) applies at once. */
  config: Configuration | undefined;
  private server: Server | undefined;
  private readonly sockets = new Set<Socket>();
  private overrides: OverrideFile | undefined;
  private hooks: Hooks | undefined;
  private routes: Route[] = [];
  private extras: unknown;
  prefix = "";
  private serial = 0;
  private rand: () => number = Math.random;

  get running(): boolean {
    return this.server !== undefined;
  }

  get routeCount(): number {
    return this.routes.length;
  }

  async start(options: Start): Promise<void> {
    if (this.server) throw new Refusal("The mock server is already running.");
    const { spec, config } = options;
    Object.assign(this, {
      spec,
      config,
      overrides: options.overrides,
      hooks: options.hooks,
      prefix: config.useServerPath ? serverPrefix(spec) : "",
      extras: undefined,
      rand: random(config.seed ^ 0x9e3779b9),
    });
    this.log.length = 0;
    this.serial = 0;
    this.refresh();
    const server = createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end('{"error":"the mock failed to answer"}');
      });
    });
    server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
    });
    const listening = Promise.withResolvers<void>();
    server.once("error", (error: NodeJS.ErrnoException) =>
      listening.reject(
        new Refusal(
          error.code === "EADDRINUSE"
            ? `Port ${config.port} is already in use: pick another (port setting).`
            : `The mock server could not listen on ${config.host}:${config.port}: ${error.message}`,
        ),
      ),
    );
    server.listen({ host: config.host, port: config.port }, () => listening.resolve());
    await listening.promise;
    this.server = server;
    const { port } = server.address() as AddressInfo;
    const shown = ["0.0.0.0", "::", "[::]"].includes(config.host) ? "localhost" : config.host;
    this.url = `http://${shown.includes(":") && !shown.startsWith("[") ? `[${shown}]` : shown}:${port}`;
    this.hooks?.output(`listening on ${this.url}${this.prefix}\n`);
  }

  async stop(status: "exited" | "cancelled" = "exited"): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    this.url = undefined;
    const closed = Promise.withResolvers<void>();
    server.close(() => closed.resolve());
    server.closeAllConnections();
    await closed.promise;
    this.hooks?.end(status, 0);
  }

  clear(): void {
    this.log.length = 0;
  }

  /** The routes follow the overrides file: extra routes it defines come and go with it. */
  private refresh(): Readonly<Record<string, Override>> {
    const found = this.overrides?.current() ?? {};
    if (found !== this.extras && this.spec) {
      this.extras = found;
      this.routes = routesOf(this.spec, this.prefix, found);
    }
    return found;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = performance.now();
    const config = this.config;
    const spec = this.spec;
    if (!config || !spec) throw new Error("not running");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    }
    const target = req.url ?? "/";
    const query = target.indexOf("?");
    const path = query < 0 ? target : target.slice(0, query);
    const method = (req.method ?? "GET").toUpperCase();
    const overrides = this.refresh();
    const route = match(this.routes, method, path);
    const jitter = this.rand();
    const roll = this.rand();
    const own: Override | undefined = route && { ...overrides["*"], ...overrides[route.key] };
    let out: Answer;
    let injected = false;
    let wait = 0;
    const cors: Record<string, string> = config.cors ? { "access-control-allow-origin": "*" } : {};
    if (size > MAX_BODY) out = json(413, { error: "request body larger than 1 MB" });
    else if (!route && method === "OPTIONS" && config.cors) {
      out = {
        status: 204,
        headers: {
          "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
          "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*",
        },
        body: "",
      };
    } else if (!route)
      out = knowsPath(this.routes, path)
        ? json(405, { error: "method not allowed", method, path })
        : json(404, { error: "no route in the spec", method, path });
    else {
      wait = (own?.delayMs ?? config.latencyMs) + Math.floor(jitter * (config.jitterMs + 1));
      if (roll * 100 < (own?.errorRate ?? config.errorRate)) {
        injected = true;
        out = json(config.errorStatus, {
          error: "injected by the api-mock error rate",
          status: config.errorStatus,
        });
      } else {
        const forced = Number(req.headers["x-mock-status"]);
        out = answer({
          route,
          spec,
          config,
          override: own,
          accept: req.headers["accept"] ?? "",
          wanted: Number.isInteger(forced) && forced >= 100 && forced <= 599 ? forced : undefined,
        });
      }
    }
    if (wait > 0) await delay(wait);
    const headers = { ...cors, ...out.headers };
    const entry: Logged = {
      id: ++this.serial,
      at: Date.now(),
      method,
      path: target,
      status: out.status,
      ms: Math.round(performance.now() - started),
      route: route?.key ?? "",
      injected,
      requestHeaders: headersOf(req.headers),
      requestBody: headWithEllipsis(Buffer.concat(chunks).toString("utf8"), config.bodyBytes),
      responseHeaders: headers,
      responseBody: headWithEllipsis(out.body, config.bodyBytes),
    };
    this.log.push(entry);
    if (this.log.length > config.logKeep) this.log.splice(0, this.log.length - config.logKeep);
    this.hooks?.output(
      `${method} ${target} ${out.status} ${entry.ms}ms${injected ? " (injected error)" : ""}\n`,
    );
    res.writeHead(out.status, { ...headers, "content-length": Buffer.byteLength(out.body) });
    res.end(out.body);
  }
}
