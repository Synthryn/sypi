import { expect, it, vi } from "vitest";
import { readReportedModels } from "./model-catalogue.ts";

const key = "dummy-catalogue-key";
const catalogue = (ids: readonly string[]) =>
  new Response(
    JSON.stringify({
      object: "list",
      data: ids.map((id) => ({ object: "model", id, owned_by: "ignored" })),
    }),
  );
const read = (fetcher: typeof fetch, signal = new AbortController().signal) =>
  readReportedModels(key, [key, "other-dummy-key"], fetcher, signal);

it("reads only reported identifiers using the fixed authenticated metadata endpoint", async () => {
  const fetcher: typeof fetch = async (url, options) => {
    expect(url).toBe("https://api.openai.com/v1/models");
    expect(options?.method).toBe("GET");
    expect(options?.redirect).toBe("manual");
    expect(new Headers(options?.headers).get("authorization")).toBe(`Bearer ${key}`);
    expect(options?.body).toBeUndefined();
    return catalogue(["gpt-reported", "model/not-an-access-grant"]);
  };
  expect(await read(fetcher)).toEqual({
    status: "reported",
    modelIds: ["gpt-reported", "model/not-an-access-grant"],
    capabilities: "unknown",
  });
  expect(await read(async () => catalogue([]))).toEqual({
    status: "reported",
    modelIds: [],
    capabilities: "unknown",
  });
});

it("refuses malformed duplicate oversized and credential-reflecting catalogues", async () => {
  for (const response of [
    catalogue(["same", "same"]),
    catalogue([key]),
    catalogue(["other-dummy-key"]),
    catalogue(["unsafe identifier"]),
    catalogue(Array.from({ length: 2049 }, (_, index) => `model-${index}`)),
    new Response("x".repeat(1_048_577)),
    new Response("not JSON"),
    new Response(JSON.stringify({ object: "list", data: [{ id: "missing-model-kind" }] })),
  ])
    expect(await read(async () => response)).toEqual({ status: "unavailable" });
});

it("refuses redirects changed destinations and HTTP failures without projecting bodies", async () => {
  const changed = catalogue(["safe"]);
  Object.defineProperty(changed, "url", { value: "https://unexpected.invalid/v1/models" });
  const opaque = catalogue(["safe"]);
  Object.defineProperty(opaque, "type", { value: "opaqueredirect" });
  for (const response of [
    changed,
    opaque,
    new Response(key, { status: 302 }),
    new Response(key, { status: 401 }),
  ])
    expect(await read(async () => response)).toEqual({ status: "unavailable" });
  expect(
    await read(async () => {
      throw new Error(key);
    }),
  ).toEqual({ status: "unavailable" });
});

it("bounds stalled fetch and body reads and discards late responses", async () => {
  vi.useFakeTimers();
  try {
    let finish: ((response: Response) => void) | undefined;
    const pending = read(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual({ status: "unavailable" });
    let cancelled = false;
    finish?.(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      ),
    );
    await Promise.resolve();
    expect(cancelled).toBe(true);
    const body = read(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              return new Promise<void>(() => undefined);
            },
          }),
        ),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await body).toEqual({ status: "unavailable" });
  } finally {
    vi.useRealTimers();
  }
});

it("aborts active reads and sends no traffic for a pre-aborted request", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  expect(
    await read(async () => {
      calls++;
      return catalogue([]);
    }, controller.signal),
  ).toEqual({ status: "unavailable" });
  expect(calls).toBe(0);
  const active = new AbortController();
  const pending = read(() => new Promise<Response>(() => undefined), active.signal);
  active.abort();
  expect(await pending).toEqual({ status: "unavailable" });
});
