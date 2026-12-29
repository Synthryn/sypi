import { expect, it } from "vitest";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../../../packages/protocol/src/session-contract.ts";
import { requestGenerateContent } from "../../../../../packages/runtime/src/providers/_dialects/generate-content.ts";

const selected = {
  accountId: "account-synthetic-1",
  apiKey: "synthetic-key-must-not-escape",
  model: "gemini-3.8-flash",
};

function body(candidateCount = 2) {
  return {
    contents: [
      { role: "user", parts: [{ text: "Check Oslo weather 🌍" }] },
      {
        role: "model",
        parts: [
          {
            functionCall: { name: "prior_call", args: { city: "Oslo" } },
            thoughtSignature: "prior-signature",
            providerPartMetadata: { source: "synthetic" },
          },
        ],
      },
    ],
    tools: [
      {
        functionDeclarations: [
          {
            name: "lookup_weather",
            parameters: { type: "object", properties: { city: { type: "string" } } },
          },
        ],
      },
    ],
    generationConfig: { candidateCount, temperature: 0.2 },
    providerOpaqueRequest: { retained: true, revision: 7 },
  };
}

function sse(value: ControlObject, id: string, event = "candidate"): string {
  return `event: ${event}\r\nid: ${id}\r\ndata: ${JSON.stringify(value)}\r\n\r\n`;
}

function responseFrom(value: string, chunkBytes = 1): Response {
  const encoded = new TextEncoder().encode(value);
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= encoded.byteLength) {
          controller.close();
          return;
        }
        const end = Math.min(encoded.byteLength, offset + chunkBytes);
        controller.enqueue(encoded.subarray(offset, end));
        offset = end;
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  );
}

function chunk(index: number, content: ControlObject, finishReason?: string): ControlObject {
  return {
    index,
    content,
    ...(finishReason === undefined ? {} : { finishReason }),
  };
}

it("GenerateContent streams retain candidate and signature ownership", async () => {
  const input = body();
  const expectedInput = JSON.parse(JSON.stringify(input)) as ControlObject;
  const stream =
    sse(
      {
        candidates: [
          chunk(
            1,
            {
              role: "model",
              parts: [
                {
                  text: "Alternate",
                  functionCall: {
                    name: "lookup_other",
                    args: { source: "alternate" },
                  },
                  thoughtSignature: "alternate-signature",
                  opaquePartMetadata: { lane: 1 },
                },
              ],
            },
            "STOP",
          ),
          chunk(0, {
            role: "model",
            parts: [
              { text: "Hello ", thought: false },
              {
                functionCall: {
                  id: "call-main",
                  name: "lookup_weather",
                  args: { city: "Oslo", unit: "C" },
                },
                thoughtSignature: "signature-main-opaque",
                partMetadata: { providerField: "keep-exactly" },
              },
            ],
          }),
        ],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 1 },
        responseId: "response-synthetic-1",
        modelVersion: "synthetic-model-version",
      },
      "chunk-1",
    ) +
    sse(
      {
        candidates: [chunk(0, { role: "model", parts: [{ text: "🌍" }] }, "STOP")],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 16 },
      },
      "chunk-2",
    );

  let captured: { readonly url: string; readonly init: RequestInit } | undefined;
  const pending = requestGenerateContent(
    { selection: selected, body: input },
    async (url, init) => {
      const address = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      captured = { url: address, init: init ?? {} };
      return responseFrom(stream, 1);
    },
  );
  const firstContent = input.contents[0];
  const firstPart = firstContent?.parts[0];
  if (!firstPart || !("text" in firstPart)) throw new Error("synthetic request text is missing");
  firstPart.text = "changed after admission";
  const result = await pending;

  expect(result.status).toBe("completed");
  if (captured === undefined) throw new Error("request was not captured");
  expect(captured.url).toBe(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse",
  );
  const url = new URL(captured.url);
  expect(url.origin).toBe("https://generativelanguage.googleapis.com");
  expect(url.search).toBe("?alt=sse");
  expect(url.search).not.toContain(selected.apiKey);
  expect(captured.init.method).toBe("POST");
  expect(captured.init.redirect).toBe("manual");
  const headers = new Headers(captured.init.headers);
  expect(headers.get("x-goog-api-key")).toBe(selected.apiKey);
  expect(headers.get("content-type")).toBe("application/json");
  expect(headers.get("accept")).toBe("text/event-stream");
  expect(JSON.parse(captured.init.body as string)).toEqual(expectedInput);

  expect(result.accountId).toBe(selected.accountId);
  expect(result.model).toBe(selected.model);
  expect(result.candidates.map(({ index }) => index)).toEqual([0, 1]);
  const primary = result.candidates.find(({ index }) => index === 0);
  const alternate = result.candidates.find(({ index }) => index === 1);
  if (primary === undefined || alternate === undefined) {
    throw new Error("both synthetic candidates must be retained");
  }
  expect(primary).toMatchObject({
    index: 0,
    text: "Hello 🌍",
    finishReason: "STOP",
  });
  expect(alternate).toMatchObject({ index: 1, text: "Alternate", finishReason: "STOP" });
  expect(primary.functionCalls).toHaveLength(1);
  expect(primary.functionCalls[0]).toMatchObject({
    name: "lookup_weather",
    id: "call-main",
    args: { city: "Oslo", unit: "C" },
    part: {
      thoughtSignature: "signature-main-opaque",
      partMetadata: { providerField: "keep-exactly" },
    },
  });
  expect(alternate.functionCalls).toMatchObject([
    { name: "lookup_other", args: { source: "alternate" } },
  ]);
  expect(primary.functionCalls).not.toContainEqual(
    expect.objectContaining({ name: "lookup_other" }),
  );
  expect(alternate.functionCalls).not.toContainEqual(
    expect.objectContaining({ name: "lookup_weather" }),
  );
  expect(primary.chunks[0]).toMatchObject({
    content: {
      parts: [
        {},
        {
          thoughtSignature: "signature-main-opaque",
          partMetadata: { providerField: "keep-exactly" },
        },
      ],
    },
  });
  expect(result.events[0]).toMatchObject({
    type: "candidate",
    id: "chunk-1",
    sseEvent: "candidate",
    payload: { responseId: "response-synthetic-1", modelVersion: "synthetic-model-version" },
  });
  expect(result.usageMetadata).toEqual({
    promptTokenCount: 12,
    candidatesTokenCount: 4,
    totalTokenCount: 16,
  });
  expect(JSON.stringify(result)).not.toContain(selected.apiKey);

  const omittedSingleIndex = await requestGenerateContent(
    { selection: selected, body: body(1) },
    async () =>
      responseFrom(
        sse(
          {
            candidates: [
              {
                content: { role: "model", parts: [{ text: "single candidate" }] },
                finishReason: "STOP",
              },
            ],
          },
          "single-index-omitted",
        ),
      ),
  );
  expect(omittedSingleIndex.status).toBe("completed");
  expect(omittedSingleIndex.candidates.map(({ index }) => index)).toEqual([0]);

  const nativeSnakeCaseBody: ControlObject = {
    contents: [{ role: "user", parts: [{ text: "native ProtoJSON input" }] }],
    generation_config: { candidate_count: 1 },
  };
  let nativeSnakeCaseBodySent: string | undefined;
  const omittedSnakeCaseIndex = await requestGenerateContent(
    { selection: selected, body: nativeSnakeCaseBody },
    async (_url, init) => {
      nativeSnakeCaseBodySent = typeof init?.body === "string" ? init.body : undefined;
      return responseFrom(
        sse(
          {
            candidates: [
              {
                content: { role: "model", parts: [{ text: "snake case candidate" }] },
                finishReason: "STOP",
              },
            ],
          },
          "snake-index-omitted",
        ),
      );
    },
  );
  expect(omittedSnakeCaseIndex.status).toBe("completed");
  expect(omittedSnakeCaseIndex.candidates.map(({ index }) => index)).toEqual([0]);
  expect(JSON.parse(nativeSnakeCaseBodySent ?? "null")).toEqual(nativeSnakeCaseBody);

  let conflictingAliasFetches = 0;
  await expect(
    requestGenerateContent(
      {
        selection: selected,
        body: {
          contents: [{ role: "user", parts: [{ text: "conflicting candidate count" }] }],
          generationConfig: { candidateCount: 1 },
          generation_config: { candidate_count: 2 },
        },
      },
      async () => {
        conflictingAliasFetches++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow("generationConfig candidate count aliases conflict");
  expect(conflictingAliasFetches).toBe(0);

  const omittedMultiIndex = await requestGenerateContent(
    { selection: selected, body: body(2) },
    async () =>
      responseFrom(
        sse(
          {
            candidates: [
              {
                content: { role: "model", parts: [{ text: "ambiguous candidate" }] },
                finishReason: "STOP",
              },
            ],
          },
          "multi-index-omitted",
        ),
      ),
  );
  expect(omittedMultiIndex).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "candidate-index-required" },
  });
  expect(omittedMultiIndex.events).toEqual([]);

  let requests = 0;
  for (const [status, expected] of [
    [401, "unauthorized"],
    [429, "rate-limited"],
  ] as const) {
    const rejected = await requestGenerateContent(
      { selection: selected, body: body() },
      async () => {
        requests++;
        return new Response(null, { status });
      },
    );
    expect(rejected).toMatchObject({ status: "rejected", error: { kind: expected } });
  }
  expect(requests).toBe(2);

  const incomplete = await requestGenerateContent({ selection: selected, body: body() }, async () =>
    responseFrom(
      sse(
        {
          candidates: [
            chunk(0, {
              parts: [{ functionCall: { name: "lookup_weather", args: { city: "Oslo" } } }],
            }),
          ],
        },
        "unfinished-call",
      ),
    ),
  );
  expect(incomplete.status).toBe("incomplete");
  expect(incomplete.candidates.map(({ functionCalls }) => functionCalls)).toEqual([[]]);

  const completedCall = sse(
    {
      candidates: [
        chunk(
          0,
          {
            role: "model",
            parts: [{ functionCall: { name: "lookup_weather", args: { city: "Oslo" } } }],
          },
          "STOP",
        ),
      ],
    },
    "completed-call",
  );
  const truncatedAfterCall = await requestGenerateContent(
    { selection: selected, body: body(1) },
    async () =>
      responseFrom(completedCall + 'data: {"usageMetadata":{"totalTokenCount":16}}\r\n', 17),
  );
  expect(truncatedAfterCall).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "truncated-sse-frame" },
  });
  expect(truncatedAfterCall.events).toHaveLength(1);
  expect(truncatedAfterCall.candidates.map(({ functionCalls }) => functionCalls)).toEqual([[]]);

  const trailingError = `data: ${JSON.stringify({
    error: { code: 503, status: "UNAVAILABLE", message: "synthetic trailing provider error" },
  })}\r\r`;
  const bareCrErrorAfterCall = await requestGenerateContent(
    { selection: selected, body: body(1) },
    async () => responseFrom(completedCall + trailingError, 17),
  );
  expect(bareCrErrorAfterCall).toMatchObject({
    status: "failed",
    error: { kind: "provider", code: 503, status: "UNAVAILABLE" },
  });
  expect(bareCrErrorAfterCall.events).toHaveLength(2);
  expect(bareCrErrorAfterCall.candidates.map(({ functionCalls }) => functionCalls)).toEqual([[]]);

  const blocked = await requestGenerateContent({ selection: selected, body: body() }, async () =>
    responseFrom(sse({ promptFeedback: { blockReason: "SAFETY" } }, "blocked")),
  );
  expect(blocked.status).toBe("blocked");
  expect(blocked.promptFeedback).toEqual({ blockReason: "SAFETY" });

  const malformed = await requestGenerateContent({ selection: selected, body: body() }, async () =>
    responseFrom("data: {bad}\n\n"),
  );
  expect(malformed).toMatchObject({ status: "unknown", error: { kind: "protocol" } });
  expect(malformed.events).toEqual([]);

  const invalidCall = await requestGenerateContent(
    { selection: selected, body: body() },
    async () =>
      responseFrom(
        sse(
          {
            candidates: [
              chunk(
                0,
                { parts: [{ functionCall: { name: "lookup", args: ["partial"] } }] },
                "STOP",
              ),
            ],
          },
          "malformed-call",
        ),
      ),
  );
  expect(invalidCall.status).toBe("unknown");
  expect(invalidCall.candidates).toEqual([]);

  const providerFailure = await requestGenerateContent(
    { selection: selected, body: body() },
    async () =>
      responseFrom(
        sse(
          { error: { code: 503, status: "UNAVAILABLE", message: "synthetic provider failure" } },
          "provider-error",
          "error",
        ),
      ),
  );
  expect(providerFailure).toMatchObject({
    status: "failed",
    error: { kind: "provider", code: 503, status: "UNAVAILABLE" },
  });

  const rawReflection = await requestGenerateContent(
    { selection: selected, body: body() },
    async () =>
      responseFrom(
        sse(
          {
            candidates: [chunk(0, { content: { parts: [{ text: selected.apiKey }] } }, "STOP")],
          },
          "raw-key",
        ),
      ),
  );
  expect(rawReflection.status).toBe("unknown");
  expect(rawReflection.events).toEqual([]);

  const escapedData = JSON.stringify({
    candidates: [chunk(0, { content: { parts: [{ text: selected.apiKey }] } }, "STOP")],
  }).replace("synthetic-key", "synth\\u0065tic-key");
  expect(escapedData).not.toContain(selected.apiKey);
  const decodedReflection = await requestGenerateContent(
    { selection: selected, body: body() },
    async () => responseFrom(`data: ${escapedData}\n\n`),
  );
  expect(decodedReflection.status).toBe("unknown");
  expect(decodedReflection.events).toEqual([]);

  const reflectedPrefix = selected.apiKey.slice(0, 10);
  const reflectedSuffix = selected.apiKey.slice(10);
  const splitFrameReflection = await requestGenerateContent(
    { selection: selected, body: body(1) },
    async () =>
      responseFrom(
        sse(
          { candidates: [chunk(0, { role: "model", parts: [{ text: reflectedPrefix }] })] },
          "key-prefix",
        ) +
          sse(
            {
              candidates: [chunk(0, { role: "model", parts: [{ text: reflectedSuffix }] }, "STOP")],
            },
            "key-suffix",
          ),
        31,
      ),
  );
  expect(splitFrameReflection).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(splitFrameReflection.events).toHaveLength(1);
  expect(
    splitFrameReflection.candidates.map(({ text, functionCalls }) => [text, functionCalls]),
  ).toEqual([[reflectedPrefix, []]]);
  expect(JSON.stringify(splitFrameReflection)).not.toContain(selected.apiKey);

  const splitPartReflection = await requestGenerateContent(
    { selection: selected, body: body(1) },
    async () =>
      responseFrom(
        sse(
          {
            candidates: [
              chunk(
                0,
                {
                  role: "model",
                  parts: [
                    { text: reflectedPrefix },
                    { text: "thought separator", thought: true },
                    { text: reflectedSuffix },
                  ],
                },
                "STOP",
              ),
            ],
          },
          "split-key-parts",
        ),
      ),
  );
  expect(splitPartReflection).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(splitPartReflection.events).toEqual([]);
  expect(splitPartReflection.candidates).toEqual([]);
  expect(JSON.stringify(splitPartReflection)).not.toContain(selected.apiKey);

  const splitThoughtReflection = await requestGenerateContent(
    { selection: selected, body: body(1) },
    async () =>
      responseFrom(
        sse(
          {
            candidates: [
              chunk(
                0,
                {
                  role: "model",
                  parts: [{ text: reflectedPrefix }, { text: reflectedSuffix, thought: true }],
                },
                "STOP",
              ),
            ],
          },
          "split-key-thought",
        ),
      ),
  );
  expect(splitThoughtReflection).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(splitThoughtReflection.events).toEqual([]);
  expect(splitThoughtReflection.candidates).toEqual([]);
  expect(JSON.stringify(splitThoughtReflection)).not.toContain(selected.apiKey);

  let invalidRequestCalls = 0;
  await expect(
    requestGenerateContent(
      {
        selection: selected,
        body: {
          contents: [{ parts: [{ text: selected.apiKey }] }],
        },
      },
      async () => {
        invalidRequestCalls++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow("selected API key");
  expect(invalidRequestCalls).toBe(0);

  const oversizedId = await requestGenerateContent(
    { selection: selected, body: body() },
    async () => responseFrom(`id: ${"x".repeat(MAX_CONTROL_FRAME_BYTES)}\ndata: {}\n\n`, 262_144),
  );
  expect(oversizedId).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "event-limit-exceeded" },
  });

  const oversizedStream = ":" + "x".repeat(900_000) + "\n";
  for (const chunkBytes of [262_144, 1_048_576]) {
    const tooLarge = await requestGenerateContent({ selection: selected, body: body() }, async () =>
      responseFrom(oversizedStream.repeat(150), chunkBytes),
    );
    expect(tooLarge).toMatchObject({
      status: "unknown",
      error: { kind: "protocol", reason: "stream-limit-exceeded" },
    });
  }
});

it("a reply of 10,000 stream events completes", async () => {
  const part = { role: "model", parts: [{ text: "a " }] };
  const wire =
    sse({ candidates: [chunk(0, part)] }, "part").repeat(10_000) +
    sse({ candidates: [chunk(0, part, "STOP")] }, "last");
  const result = await requestGenerateContent({ selection: selected, body: body(1) }, async () =>
    responseFrom(wire, 65_536),
  );
  expect(result).toMatchObject({
    status: "completed",
    candidates: [{ index: 0, text: "a ".repeat(10_001) }],
  });
});

it("refuses a key that arrives one character per chunk, after other text", async () => {
  const pieces = ["Here it is: ", ...selected.apiKey.split("")];
  const result = await requestGenerateContent({ selection: selected, body: body(1) }, async () =>
    responseFrom(
      pieces
        .map((text, index) =>
          sse({ candidates: [chunk(0, { role: "model", parts: [{ text }] })] }, `split-${index}`),
        )
        .join(""),
      64,
    ),
  );
  expect(result).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(JSON.stringify(result)).not.toContain(selected.apiKey);
});
