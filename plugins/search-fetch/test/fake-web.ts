import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Request } from "../src/consumer.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
export const PLAIN = `${"Zażółć gęślą jaźń — line of plain text.\n".repeat(900)}END`;

export interface Fake {
  readonly url: string;
  /** Request log: `METHOD path` with the Authorization header, when one was sent. */
  readonly seen: {
    line: string;
    auth: string | undefined;
    body: string;
    search: string;
  }[];
  close(): Promise<void>;
}

const json = (response: ServerResponse, value: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};
const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => resolve(body));
  });

/** One server standing in for every engine and for documentation pages. */
export async function fakeWeb(): Promise<Fake> {
  const seen: Fake["seen"] = [];
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request);
      const url = new URL(request.url ?? "/", "http://fake");
      const subscription = request.headers["x-subscription-token"];
      const auth =
        request.headers["authorization"] ??
        (subscription ? `X-Subscription-Token ${String(subscription)}` : undefined) ??
        (request.headers["x-api-key"]
          ? `X-API-Key ${String(request.headers["x-api-key"])}`
          : undefined);
      seen.push({
        line: `${request.method} ${url.pathname}`,
        auth,
        body,
        search: url.search,
      });
      const query =
        url.searchParams.get("q") ?? (body ? (JSON.parse(body) as { query?: string }).query : "");
      if (url.pathname.startsWith("/jina/"))
        return json(response, {
          data: [
            {
              title: "Jina hit",
              url: "https://jina.example/a",
              description: "jina says",
            },
            {
              title: "Not web",
              url: "javascript:alert(1)",
              description: "dropped",
            },
          ],
        });
      switch (url.pathname) {
        case "/searxng":
          return json(response, {
            results: [
              {
                url: "https://one.example/a",
                title: "One",
                content: `Found ${query} here`,
              },
              {
                url: "https://one.example/a",
                title: "Duplicate",
                content: "dropped",
              },
              {
                url: "ftp://bad.example/",
                title: "Not web",
                content: "dropped",
              },
              { url: "https://two.example/", title: "Two", content: "Second" },
            ],
          });
        case "/searxng-basic":
          if (auth !== `Basic ${Buffer.from("ann:pw").toString("base64")}`)
            return json(response, { detail: "unauthorized" }, 401);
          return json(response, {
            results: [
              {
                url: "https://basic.example/",
                title: "Behind auth",
                content: "ok",
              },
            ],
          });
        case "/tavily/search":
          if (auth !== "Bearer tvly-secret") return json(response, { detail: "unauthorized" }, 401);
          return json(response, {
            results: [
              {
                url: "https://tav.example/x",
                title: "Tavily hit",
                content: "tavily says",
                score: 0.9,
              },
            ],
          });
        case "/exa/search":
          if (auth !== "Bearer exa-secret") return json(response, { error: "no" }, 401);
          return json(response, {
            results: [
              {
                url: "https://exa.example/y",
                title: "Exa hit",
                text: "exa says",
                id: "1",
              },
            ],
          });
        case "/ddg/html/":
          response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
          });
          return response.end(fixture("duckduckgo.html"));
        case "/brave/res/v1/web/search":
          return json(response, {
            web: {
              results: [
                {
                  url: "https://brave.example/z",
                  title: "Brave hit",
                  description: `brave ${query}`,
                },
              ],
            },
          });
        case "/kagi/api/v0/search":
          return json(response, {
            data: [
              {
                t: 0,
                url: "https://kagi.example/k",
                title: "Kagi hit",
                snippet: "kagi says",
              },
              { t: 1, list: ["related search"] },
            ],
          });
        case "/perplexity/search":
          return json(response, {
            results: [
              {
                title: "Perplexity hit",
                url: "https://pplx.example/p",
                snippet: "pplx says",
              },
              {
                title: "Not web",
                url: "ftp://pplx.example/",
                snippet: "dropped",
              },
            ],
          });
        case "/firecrawl/v1/search":
          return json(response, {
            success: true,
            data: [
              {
                title: "Firecrawl hit",
                url: "https://fc.example/f",
                description: "fc says",
              },
              {
                title: "Not web",
                url: "file:///etc/passwd",
                description: "dropped",
              },
            ],
          });
        case "/parallel/v1/search":
          return json(response, {
            results: [
              {
                title: "Parallel hit",
                url: "https://par.example/p",
                excerpts: ["par", "says"],
              },
              {
                title: "Not web",
                url: "data:text/html,x",
                excerpts: ["dropped"],
              },
            ],
          });
        case "/hn/api/v1/search":
          return json(response, {
            hits: [
              {
                title: "HN story",
                url: "https://hn.example/s",
                objectID: "1",
                points: 42,
                num_comments: 7,
              },
              {
                title: "Ask HN: rust?",
                url: null,
                objectID: "2",
                points: 3,
                num_comments: 1,
              },
            ],
          });
        case "/marginalia/search/rust":
          return json(response, {
            license: "CC-BY-NC-SA",
            results: [
              {
                url: "https://marg.example/a",
                title: "Small web",
                description: "marg says",
              },
              {
                url: "javascript:alert(1)",
                title: "Not web",
                description: "dropped",
              },
            ],
          });
        case "/yacy/yacysearch.json":
          return json(response, {
            channels: [
              {
                items: [
                  {
                    title: "Peer hit",
                    link: "https://yacy.example/p",
                    description: "yacy says",
                  },
                  {
                    title: "Not web",
                    link: "ftp://yacy.example/",
                    description: "dropped",
                  },
                ],
              },
            ],
          });
        case "/serper/search":
          if (auth !== "X-API-Key sp-secret") return json(response, { message: "no" }, 403);
          return json(response, {
            organic: [
              {
                title: "Serper hit",
                link: "https://serper.example/s",
                snippet: "serper says",
                position: 1,
              },
              {
                title: "Not web",
                link: "data:text/html,x",
                snippet: "dropped",
              },
            ],
          });
        case "/startpage/sp/search":
        case "/startpage-changed/sp/search":
        case "/ecosia/search":
        case "/ecosia-changed/search":
        case "/startpage-inner/sp/search":
        case "/ecosia-inner/search":
          response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
          });
          return response.end(fixture(`${url.pathname.split("/")[1]}.html`));
        case "/":
          response.writeHead(200, { "content-type": "text/html" });
          return response.end("<html><body><main><p>Home page html</p></main></body></html>");
        case "/llms.txt":
          response.writeHead(200, { "content-type": "text/markdown" });
          return response.end("# Site\n\n> Summary for models.\n");
        case "/alt":
        case "/alt-dead":
        case "/alt-foreign":
          response.writeHead(200, { "content-type": "text/html" });
          return response.end(
            `<html><head><title>Alt page</title><link rel="alternate" type="text/markdown" href="${
              url.pathname === "/alt"
                ? "/alt.md"
                : url.pathname === "/alt-dead"
                  ? "/missing.md"
                  : "https://elsewhere.example/alt.md"
            }"></head><body><main><h1>Alt page</h1><p>Html body text that is long enough to be the main content of the page here.</p></main></body></html>`,
          );
        case "/alt.md":
          response.writeHead(200, { "content-type": "text/markdown" });
          return response.end("# Alt page\n\nMarkdown twin text.\n");
        case "/empty-ddg/html/":
          response.writeHead(200, { "content-type": "text/html" });
          return response.end(
            "<html><body><div class='anomaly-modal'>Unusual traffic</div></body></html>",
          );
        case "/empty":
          return json(response, { results: [] });
        case "/article":
        case "/docs":
          response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
          });
          return response.end(fixture(`${url.pathname.slice(1)}.html`));
        case "/plain":
          response.writeHead(200, {
            "content-type": "text/plain; charset=utf-8",
          });
          return response.end(PLAIN);
        case "/pdf":
          response.writeHead(200, { "content-type": "application/pdf" });
          return response.end("%PDF-1.7\n\u0000\u0001 binary");
        case "/big.json":
          return json(response, { filler: "x".repeat(20000) });
        default:
          response.writeHead(404);
          return response.end("missing");
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * The host's side of a network effect: admit, then execute. It adds the destination's stored token as a
 * bearer header (as the host does, so the plugin never holds it) and cuts bodies at the destination cap.
 */
export function hostOver(
  options: {
    tokens?: Record<string, string>;
    /** Non-bearer stored credentials, as the host applies them for the destination's scheme. */
    credentials?: Record<
      string,
      {
        scheme: "basic" | "Bot" | "X-Subscription-Token" | "X-API-Key";
        value: string;
      }
    >;
    caps?: Record<string, number>;
  } = {},
): Request {
  const admitted = new Map<
    string,
    {
      destinationId: string;
      method: string;
      url: string;
      headers: Record<string, string>;
      body: string;
    }
  >();
  let serial = 0;
  return (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      const effect = params["effect"] as {
        destinationId: string;
        method: string;
        url: string;
        headers: Record<string, string>;
        body: string;
      };
      const actionId = `a${++serial}`;
      admitted.set(actionId, effect);
      return { actionId, actionRevision: "r", remainingMs: 10000 };
    }
    if (method === "host.effect.execute") {
      const effect = admitted.get(params["actionId"] as string);
      if (!effect) throw new Error("not admitted");
      const token = options.tokens?.[effect.destinationId];
      const stored = options.credentials?.[effect.destinationId];
      const credential: Record<string, string> =
        stored?.scheme === "X-Subscription-Token" || stored?.scheme === "X-API-Key"
          ? { [stored.scheme]: stored.value }
          : stored?.scheme === "basic"
            ? {
                Authorization: `Basic ${Buffer.from(stored.value).toString("base64")}`,
              }
            : stored
              ? { Authorization: `${stored.scheme} ${stored.value}` }
              : {};
      const reply = await fetch(effect.url, {
        method: effect.method,
        headers: {
          ...effect.headers,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...credential,
        },
        ...(effect.method === "POST" ? { body: effect.body } : {}),
      });
      const raw = Buffer.from(await reply.arrayBuffer());
      const cap = effect.method === "GET" ? (options.caps?.[effect.destinationId] ?? 4096) : 16384;
      return {
        status: "completed",
        value: {
          statusCode: reply.status,
          body: raw.subarray(0, cap).toString("utf8"),
          contentType: token || stored ? "" : (reply.headers.get("content-type") ?? ""),
          ...(effect.method === "GET" ? { truncated: raw.length >= cap } : {}),
        },
      };
    }
    throw new Error(`unexpected ${method}`);
  }) as unknown as Request;
}
