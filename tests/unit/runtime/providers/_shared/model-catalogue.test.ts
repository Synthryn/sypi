import { expect, it, vi } from "vitest";
import { readReportedModels } from "../../../../../packages/runtime/src/providers/_shared/model-catalogue.ts";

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
/** A valid body padded past the 1 MiB cap, so only the cap can refuse it. */
const oversized = async (valid: Response) =>
  new Response((await valid.text()) + " ".repeat(1_048_576), valid);

const nativePage = (family: "messages" | "generate-content", ids: string[], next?: string) =>
  new Response(
    JSON.stringify(
      family === "messages"
        ? {
            data: ids.map((id) => ({ type: "model", id })),
            has_more: next !== undefined,
            last_id: next ?? ids.at(-1) ?? null,
          }
        : {
            models: ids.map((name) => ({ name })),
            ...(next === undefined ? {} : { nextPageToken: next }),
          },
    ),
  );
const readNative = (
  family: "messages" | "generate-content",
  fetcher: typeof fetch,
  signal = new AbortController().signal,
) => readReportedModels(key, [key, "other-dummy-key"], fetcher, signal, family);

it("native catalogues retain complete bounded pages under captured provider authority", async () => {
  for (const family of ["messages", "generate-content"] as const) {
    const firstId = family === "messages" ? "native-a" : "models/native-a";
    const secondId = family === "messages" ? "native-b" : "models/native-b";
    const ids = [firstId, secondId];
    const cursor = family === "messages" ? firstId : "page+/=2";
    let calls = 0;
    let signal: AbortSignal | null | undefined;
    const result = await readNative(family, async (input, options) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      expect(url.origin + url.pathname).toBe(
        family === "messages"
          ? "https://api.anthropic.com/v1/models"
          : "https://generativelanguage.googleapis.com/v1beta/models",
      );
      expect(url.searchParams.get(family === "messages" ? "limit" : "pageSize")).toBe("1000");
      expect(url.searchParams.get(family === "messages" ? "after_id" : "pageToken")).toBe(
        calls === 0 ? null : cursor,
      );
      expect(url.searchParams.has("key")).toBe(false);
      const headers = new Headers(options?.headers);
      expect(headers.get(family === "messages" ? "x-api-key" : "x-goog-api-key")).toBe(key);
      expect(headers.get("authorization")).toBeNull();
      expect(headers.get("anthropic-version")).toBe(family === "messages" ? "2023-06-01" : null);
      expect(options?.redirect).toBe("manual");
      expect(options?.method).toBe("GET");
      expect(options?.body).toBeUndefined();
      if (calls === 0) signal = options?.signal;
      expect(options?.signal).toBe(signal);
      return calls++ === 0 ? nativePage(family, [firstId], cursor) : nativePage(family, [secondId]);
    });
    expect(result).toEqual({ status: "reported", modelIds: ids, capabilities: "unknown" });
    expect(calls).toBe(2);
    expect(await readNative(family, async () => nativePage(family, []))).toEqual({
      status: "reported",
      modelIds: [],
      capabilities: "unknown",
    });
  }
  expect(await readNative("generate-content", async () => new Response("{}"))).toEqual({
    status: "reported",
    modelIds: [],
    capabilities: "unknown",
  });
});

it("native catalogue failures never become partial success or credential disclosure", async () => {
  for (const family of ["messages", "generate-content"] as const) {
    const id = family === "messages" ? "native-a" : "models/native-a";
    const changed = nativePage(family, []);
    Object.defineProperty(changed, "url", { value: "https://unexpected.invalid/models" });
    for (const bad of [
      nativePage(family, [id]),
      nativePage(family, [family === "messages" ? key : `models/${key}`]),
      nativePage(family, [family === "messages" ? "other-dummy-key" : "models/other-dummy-key"]),
      nativePage(family, ["unsafe identifier"]),
      nativePage(family, [], "next"),
      nativePage(
        family,
        [family === "messages" ? "native-b" : "models/native-b"],
        "other-dummy-key",
      ),
      new Response(JSON.stringify({ error: { message: key } })),
      new Response(JSON.stringify({ unrelated: [] })),
      new Response(
        JSON.stringify(
          family === "messages"
            ? { data: [], has_more: "false" }
            : { models: [], nextPageToken: 42 },
        ),
      ),
      new Response(new Uint8Array([0xff])),
      await oversized(nativePage(family, [family === "messages" ? "native-b" : "models/native-b"])),
      new Response(key, { status: 302 }),
      new Response(key, { status: 401 }),
      changed,
    ]) {
      let calls = 0;
      const result = await readNative(family, async () =>
        calls++ === 0 ? nativePage(family, [id], family === "messages" ? id : "first") : bad,
      );
      expect(result).toEqual({ status: "unavailable" });
      expect(calls).toBe(2);
      expect(JSON.stringify(result)).not.toContain(key);
    }
    let calls = 0;
    expect(
      await readNative(family, async () => {
        const nextId = `${family === "messages" ? "native-" : "models/native-"}${calls++}`;
        return nativePage(family, [nextId], family === "messages" ? nextId : "cycle");
      }),
    ).toEqual({ status: "unavailable" });
    expect(calls).toBe(family === "messages" ? 4 : 2);
    calls = 0;
    expect(
      await readNative(family, async () => {
        const count = calls++ === 0 ? 1000 : 1049;
        return nativePage(
          family,
          Array.from(
            { length: count },
            (_, index) =>
              `${family === "messages" ? "native-" : "models/native-"}${calls}-${index}`,
          ),
          calls === 1 ? (family === "messages" ? "native-1-999" : "next") : undefined,
        );
      }),
    ).toEqual({ status: "unavailable" });
    const controller = new AbortController();
    calls = 0;
    expect(
      await readNative(
        family,
        async () => {
          if (calls++ === 0) return nativePage(family, [id], family === "messages" ? id : "next");
          controller.abort();
          return nativePage(family, [family === "messages" ? "native-b" : "models/native-b"]);
        },
        controller.signal,
      ),
    ).toEqual({ status: "unavailable" });
    expect(calls).toBe(2);
    for (const cursor of ["other-dummy-key", "bad cursor", "x".repeat(2049)]) {
      calls = 0;
      expect(
        await readNative(family, async () => {
          calls++;
          return nativePage(family, [id], cursor);
        }),
      ).toEqual({ status: "unavailable" });
      expect(calls).toBe(1);
    }
  }
});

it("native catalogue later pages share the total deadline and discard late bodies", async () => {
  vi.useFakeTimers();
  try {
    for (const family of ["messages", "generate-content"] as const) {
      let finish: ((response: Response) => void) | undefined;
      let calls = 0;
      let signal: AbortSignal | null | undefined;
      const pending = readNative(family, (_url, options) => {
        signal = options?.signal;
        return new Promise<Response>((resolve) => {
          calls++;
          finish = resolve;
        });
      });
      await vi.advanceTimersByTimeAsync(6_000);
      finish?.(
        nativePage(
          family,
          [family === "messages" ? "native-a" : "models/native-a"],
          family === "messages" ? "native-a" : "next",
        ),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toBe(2);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await pending).toEqual({ status: "unavailable" });
      expect(signal?.aborted).toBe(true);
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
    }
  } finally {
    vi.useRealTimers();
  }
});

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
    await oversized(catalogue(["safe"])),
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
