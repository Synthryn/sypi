import { describe, expect, it } from "vitest";
import { safeHttpGet, type SafeHttpIO, type SafeHttpTransport } from "../src/core/safe-http.ts";

function io(
  transport: SafeHttpTransport,
  resolve: SafeHttpIO["resolve"] = async () => ["203.0.113.10"],
): SafeHttpIO {
  return { transport, resolve };
}

describe("safe HTTP extension SDK capability", () => {
  it("fails closed before transport for a private URL", async () => {
    let calls = 0;
    await expect(
      safeHttpGet(
        { url: "http://127.0.0.1/private", headers: {}, maxBytes: 1024 },
        io(async () => {
          calls += 1;
          return new Response("unexpected");
        }),
      ),
    ).rejects.toThrow("loopback");
    expect(calls).toBe(0);
  });

  it("fails closed when DNS resolves a public hostname to a private address", async () => {
    let calls = 0;
    await expect(
      safeHttpGet(
        { url: "https://public.example/private", headers: {}, maxBytes: 1024 },
        io(
          async () => {
            calls += 1;
            return new Response("unexpected");
          },
          async () => ["169.254.169.254"],
        ),
      ),
    ).rejects.toThrow("cloud metadata");
    expect(calls).toBe(0);
  });

  it("revalidates DNS at every redirect without network access", async () => {
    const requests: string[] = [];
    const lookups: string[] = [];
    const result = await safeHttpGet(
      { url: "https://public.example/start", headers: { accept: "text/plain" }, maxBytes: 16 },
      io(
        async (url) => {
          requests.push(url);
          return url.endsWith("/start")
            ? new Response(null, {
                status: 302,
                headers: { location: "https://other.example/final" },
              })
            : new Response("ok", { status: 200 });
        },
        async (hostname) => {
          lookups.push(hostname);
          return ["203.0.113.10"];
        },
      ),
    );
    expect(requests).toEqual(["https://public.example/start", "https://other.example/final"]);
    expect(lookups).toEqual(["public.example", "other.example"]);
    expect(new TextDecoder().decode(result.body)).toBe("ok");
  });

  it("strips credential headers on a cross-origin redirect but keeps the rest", async () => {
    const sentHeaders: Record<string, string>[] = [];
    const result = await safeHttpGet(
      {
        url: "https://public.example/start",
        headers: {
          Authorization: "Bearer host-a-secret",
          Cookie: "session=host-a",
          "Proxy-Authorization": "Basic host-a",
          accept: "text/plain",
        },
        maxBytes: 16,
      },
      io(async (url, init) => {
        sentHeaders.push(init.headers);
        return url.endsWith("/start")
          ? new Response(null, {
              status: 302,
              headers: { location: "https://other.example/final" },
            })
          : new Response("ok", { status: 200 });
      }),
    );
    expect(sentHeaders[0]).toMatchObject({ Authorization: "Bearer host-a-secret" });
    expect(sentHeaders[1]).toEqual({ accept: "text/plain" });
    expect(new TextDecoder().decode(result.body)).toBe("ok");
  });

  it("keeps credential headers on a same-origin redirect", async () => {
    const sentHeaders: Record<string, string>[] = [];
    await safeHttpGet(
      {
        url: "https://public.example/start",
        headers: { Authorization: "Bearer host-a-secret" },
        maxBytes: 16,
      },
      io(async (url, init) => {
        sentHeaders.push(init.headers);
        return url.endsWith("/start")
          ? new Response(null, {
              status: 302,
              headers: { location: "https://public.example/final" },
            })
          : new Response("ok", { status: 200 });
      }),
    );
    expect(sentHeaders[1]).toEqual({ Authorization: "Bearer host-a-secret" });
  });

  it("cancels a streamed body that exceeds the declared cap", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller): void {
        controller.enqueue(new TextEncoder().encode("too-large"));
      },
      cancel(): void {
        cancelled = true;
      },
    });
    await expect(
      safeHttpGet(
        { url: "https://public.example/data", headers: {}, maxBytes: 3 },
        io(async () => new Response(body)),
      ),
    ).rejects.toThrow("response exceeds 3 byte cap");
    expect(cancelled).toBe(true);
  });
});
