import { describe, expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  applyNativeRoute,
  type NativeProviderDescriptor,
} from "../../../../packages/runtime/src/providers/_shared/native-provider.ts";
import {
  KEY,
  answer,
  finalUrl,
  modelOf,
  recorder,
  requestBody,
  send,
  summarize,
  type NativeResult,
  type Seen,
} from "./native-fixtures.ts";
import {
  GOOGLE_PROVIDERS,
  MESSAGES_PROVIDERS,
  NATIVE_PROVIDERS,
  RESPONSES_PROVIDERS,
  hostTransport,
  nativeProvider,
} from "../../../../packages/runtime/src/providers/registry.ts";

// Every route here is `offline-tested`: synthetic fixtures in each wire's documented shapes.
const KEY_HEADERS = ["authorization", "x-api-key", "api-key", "x-goog-api-key"];
const NATIVE_HEADER = {
  responses: "authorization",
  messages: "x-api-key",
  "generate-content": "x-goog-api-key",
};
const USAGE = {
  responses: { input_tokens: 9, output_tokens: 4 },
  messages: { input_tokens: 9, output_tokens: 4 },
  "generate-content": { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 },
};
/**
 * Vertex shares the Gemini dialect and its cloud authentication has its own tests; hosts with their
 * own wire (an envelope, a token exchange) answer the account transport and are tested there.
 */
const ROUTES = NATIVE_PROVIDERS.filter(
  (provider) => provider.auth.key !== "cloud" && hostTransport(provider.id) === undefined,
);

const headersOf = (seen: Seen) => new Headers(seen.init.headers);
const sent = (seen: Seen) => JSON.parse(seen.init.body as string) as ControlObject;
function keyHeaderOf(d: NativeProviderDescriptor): string {
  if (d.kind === "azure-responses") return "api-key";
  const style = d.route?.keyHeader ?? "native";
  return style === "bearer" ? "authorization" : style === "native" ? NATIVE_HEADER[d.wire] : style;
}
/** Gemini carries the model in the URL and streaming in the verb; the other wires in the body. */
function wireShape(d: NativeProviderDescriptor, call: Seen): [unknown[], unknown[]] {
  const body = sent(call);
  return d.wire === "generate-content"
    ? [
        [call.url.includes(`/models/${modelOf(d)}:streamGenerateContent`), "model" in body],
        [true, false],
      ]
    : [
        [body["model"], body["stream"]],
        [modelOf(d), true],
      ];
}
function reasoningOf(result: NativeResult): unknown {
  if ("candidates" in result)
    return result.candidates[0]?.chunks.flatMap((chunk) => JSON.stringify(chunk)).join("");
  if ("message" in result) return JSON.stringify(result.message);
  return JSON.stringify(result.events.map((event) => event.payload));
}

describe("native provider registry", () => {
  it("lists each family in picker order with unique ids, all offline-tested", () => {
    expect(RESPONSES_PROVIDERS.map((p) => p.id)).toEqual([
      "responses",
      "xai-responses",
      "azure-responses",
      "meta-responses",
      "sakana",
      "gitlab-duo-openai",
    ]);
    expect(MESSAGES_PROVIDERS.map((p) => p.id)).toEqual([
      "messages",
      "minimax-anthropic",
      "minimax-code",
      "minimax-code-cn",
      "zai-anthropic",
      "vercel-ai-gateway",
      "cloudflare-ai-gateway",
      "gitlab-duo",
    ]);
    expect(GOOGLE_PROVIDERS.map((p) => p.id)).toEqual([
      "generate-content",
      "google-vertex",
      "google-gemini-cli",
    ]);
    expect(new Set(NATIVE_PROVIDERS.map((p) => p.id)).size).toBe(NATIVE_PROVIDERS.length);
    expect(new Set(NATIVE_PROVIDERS.map((p) => p.label)).size).toBe(NATIVE_PROVIDERS.length);
    expect(NATIVE_PROVIDERS.length).toBeGreaterThan(0);
    expect(NATIVE_PROVIDERS.every((p) => p.status === "offline-tested")).toBe(true);
    expect(nativeProvider("nope")).toBeUndefined();
  });

  it("gives the Messages and Gemini kinds an output limit and Responses kinds none", () => {
    expect(nativeProvider("messages")?.options).toEqual({ maxOutputTokens: 4096 });
    expect(nativeProvider("generate-content")?.options).toEqual({ maxOutputTokens: 4096 });
    expect(nativeProvider("responses")?.options).toBeUndefined();
  });
});

describe.each(ROUTES)("$id route", (descriptor) => {
  it("posts the documented request with the key only in its header", async () => {
    const { seen, fetcher } = recorder(() => answer(descriptor));
    await send(descriptor, fetcher);
    expect(seen).toHaveLength(1);
    const [call] = seen as [Seen];
    expect(call.url).toBe(finalUrl(descriptor));
    expect(call.init.method).toBe("POST");
    expect(call.init.redirect).toBe("manual");
    const headers = headersOf(call);
    const header = keyHeaderOf(descriptor);
    expect(headers.get(header)).toBe(header === "authorization" ? `Bearer ${KEY}` : KEY);
    expect(KEY_HEADERS.filter((name) => name !== header && headers.has(name))).toEqual([]);
    expect(headers.get("accept")).toBe("text/event-stream");
    expect(call.url).not.toContain(KEY);
    const body = sent(call);
    expect(JSON.stringify(body)).not.toContain(KEY);
    const [actual, expected] = wireShape(descriptor, call);
    expect(actual).toEqual(expected);
  });

  it("parses reasoning, text, a tool call and usage", async () => {
    const { fetcher } = recorder(() => answer(descriptor));
    const result = await send(descriptor, fetcher);
    expect(summarize(result)).toMatchObject({
      status: "completed",
      text: "Hello world",
      calls: [["read", { path: "note.txt" }]],
      usage: USAGE[descriptor.wire],
    });
    expect(reasoningOf(result)).toContain("Thinking.");
  });

  it("maps HTTP failures to classes without retrying", async () => {
    const statuses: [number, string, string][] = [
      [401, "rejected", "unauthorized"],
      [429, "rejected", "rate-limited"],
      [503, "unknown", "http"],
    ];
    for (const [status, outcome, kind] of statuses) {
      const { seen, fetcher } = recorder(() => new Response("{}", { status }));
      expect(await send(descriptor, fetcher)).toMatchObject({
        status: outcome,
        error: { kind },
      });
      expect(seen).toHaveLength(1);
    }
  });

  it("never follows a redirect with the credential", async () => {
    const { seen, fetcher } = recorder(
      () =>
        new Response(null, { status: 307, headers: { location: "https://elsewhere.invalid/" } }),
    );
    expect(await send(descriptor, fetcher)).toMatchObject({
      status: "rejected",
      error: { kind: "redirect", status: 307 },
    });
    expect(seen).toHaveLength(1);
  });

  it("refuses a reply that reflects the credential", async () => {
    const { fetcher } = recorder(() => answer(descriptor, KEY));
    const result = await send(descriptor, fetcher);
    expect(result.status).not.toBe("completed");
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("does not send when already cancelled and reports it", async () => {
    const { seen, fetcher } = recorder(() => answer(descriptor));
    expect(await send(descriptor, fetcher, AbortSignal.abort())).toMatchObject({
      status: "cancelled",
      error: { kind: "cancelled-before-send" },
    });
    expect(seen).toHaveLength(0);
  });

  it("reports a transport abort as cancellation", async () => {
    const controller = new AbortController();
    const { fetcher } = recorder(
      () =>
        new Promise<Response>((_, reject) =>
          controller.signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    );
    const pending = send(descriptor, fetcher, controller.signal);
    controller.abort();
    expect(await pending).toMatchObject({ status: "unknown", error: { kind: "cancelled" } });
  });
});

describe.each(ROUTES.filter((provider) => provider.route !== null))(
  "$id route ownership",
  (descriptor) => {
    it("refuses a request to any address but the dialect's own", () => {
      const request = { url: "https://elsewhere.invalid/v1", headers: new Headers(), body: "{}" };
      expect(() => applyNativeRoute(descriptor, {}, request, KEY)).toThrow(/provider route/u);
    });
  },
);

describe("sakana quirks", () => {
  const sakana = nativeProvider("sakana") as NativeProviderDescriptor;
  it("drops the encrypted-reasoning include and replayed encrypted reasoning items", async () => {
    const { seen, fetcher } = recorder(() => answer(sakana));
    const body: ControlObject = {
      ...requestBody(sakana),
      include: ["reasoning.encrypted_content"],
      input: [
        { type: "reasoning", id: "rs-0", summary: [], encrypted_content: "from-another-host" },
        { role: "user", content: [{ type: "input_text", text: "Read the note." }] },
      ],
    };
    await send(sakana, fetcher, undefined, body);
    const out = sent(seen[0] as Seen);
    expect(out["include"]).toBeUndefined();
    expect(out["input"]).toEqual([
      { role: "user", content: [{ type: "input_text", text: "Read the note." }] },
    ]);
  });
});
