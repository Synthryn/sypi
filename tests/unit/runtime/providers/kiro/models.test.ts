import { describe, expect, it } from "vitest";
import { resolveKiroApiKeyRegion } from "../../../../../packages/runtime/src/providers/kiro/endpoint.ts";
import { listKiroModels } from "../../../../../packages/runtime/src/providers/kiro/models.ts";

type Handler = (region: string, body: Record<string, unknown>) => Response;

function fake(handler: Handler): {
  fetcher: typeof fetch;
  calls: { region: string; body: Record<string, unknown>; headers: Headers }[];
} {
  const calls: { region: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const region =
      /management\.([^.]+)\.kiro\.dev/.exec(
        url instanceof Request ? url.url : url.toString(),
      )?.[1] ?? "";
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
      string,
      unknown
    >;
    calls.push({ region, body, headers: new Headers(init?.headers) });
    return handler(region, body);
  };
  return { fetcher, calls };
}

const json = (value: unknown) => new Response(JSON.stringify(value));
const model = (id: string, extra: Record<string, unknown> = {}) => ({
  modelId: id,
  modelName: id.toUpperCase(),
  tokenLimits: { maxInputTokens: 200000, maxOutputTokens: 8000 },
  supportedInputTypes: ["TEXT", "IMAGE"],
  ...extra,
});

describe("kiro api-key region resolution", () => {
  it("uses the pinned region without probing", async () => {
    const { fetcher, calls } = fake(() => json({}));
    const result = await resolveKiroApiKeyRegion({
      token: "ksk_k",
      env: { KIRO_API_REGION: "eu-west-1" },
      fetcher,
    });
    expect(result).toEqual({ region: "eu-west-1" });
    expect(calls).toHaveLength(0);
  });

  it("rejects an invalid pin", async () => {
    await expect(
      resolveKiroApiKeyRegion({
        token: "ksk_k",
        env: { KIRO_API_REGION: "evil.com/x" },
        fetcher: fake(() => json({})).fetcher,
      }),
    ).rejects.toMatchObject({ kind: "region" });
  });

  it("accepts exactly one answering region and keeps its first page", async () => {
    const { fetcher, calls } = fake((region) =>
      region === "us-east-1" ? json({ models: [] }) : new Response("{}", { status: 403 }),
    );
    const result = await resolveKiroApiKeyRegion({ token: "ksk_k", env: {}, fetcher });
    expect(result).toEqual({ region: "us-east-1", firstPage: { models: [] } });
    expect(calls.map((c) => c.region).toSorted()).toEqual(["eu-central-1", "us-east-1"]);
    expect(calls[0]?.headers.get("tokentype")).toBe("API_KEY");
    expect(calls[0]?.headers.get("x-amz-target")).toBe(
      "KiroControlPlaneBearerService.ListAvailableModels",
    );
  });

  it("errors when both regions answer", async () => {
    const { fetcher } = fake(() => json({ models: [] }));
    await expect(
      resolveKiroApiKeyRegion({ token: "ksk_k", env: {}, fetcher }),
    ).rejects.toMatchObject({
      kind: "region",
      message: expect.stringMatching(/several regions/),
    });
  });

  it("errors when no region answers", async () => {
    const { fetcher } = fake(() => new Response("{}", { status: 401 }));
    await expect(
      resolveKiroApiKeyRegion({ token: "ksk_k", env: {}, fetcher }),
    ).rejects.toMatchObject({
      kind: "region",
      message: expect.stringMatching(/No Kiro region/),
    });
  });
});

describe("kiro model listing", () => {
  it("follows nextToken across pages, dedupes, and skips unusable entries", async () => {
    const { fetcher, calls } = fake((_region, body) =>
      body["nextToken"] === undefined
        ? json({ models: [model("a"), { modelId: "no-limits" }], nextToken: "p2" })
        : body["nextToken"] === "p2"
          ? json({ models: [model("a"), model("b")], nextToken: "p3" })
          : json({ models: [model("c")] }),
    );
    const listing = await listKiroModels({
      token: "tok",
      region: "us-east-1",
      profileArn: "arn:aws:codewhisperer:us-east-1:1:profile/X",
      fetcher,
    });
    expect(listing.models.map((m) => m.id)).toEqual(["a", "b", "c"]);
    expect(listing.models[0]).toMatchObject({
      name: "A",
      contextWindow: 200000,
      maxOutputTokens: 8000,
      vision: true,
    });
    expect(calls).toHaveLength(3);
    expect(calls[0]?.body).toEqual({
      origin: "KIRO_CLI",
      profileArn: "arn:aws:codewhisperer:us-east-1:1:profile/X",
    });
    expect(calls[1]?.body["nextToken"]).toBe("p2");
    expect(calls[0]?.headers.get("tokentype")).toBeNull();
  });

  it("stops on a repeated token", async () => {
    const { fetcher, calls } = fake(() => json({ models: [model("a")], nextToken: "same" }));
    const listing = await listKiroModels({ token: "t", region: "us-east-1", fetcher });
    expect(listing.models).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it("reuses the probe's first page for an unpinned key", async () => {
    const { fetcher, calls } = fake((region, body) =>
      region !== "eu-central-1"
        ? new Response("{}", { status: 403 })
        : body["nextToken"]
          ? json({ models: [model("b")] })
          : json({ models: [model("a")], nextToken: "n" }),
    );
    const listing = await listKiroModels({ token: "ksk_k", env: {}, fetcher });
    expect(listing.region).toBe("eu-central-1");
    expect(listing.models.map((m) => m.id)).toEqual(["a", "b"]);
    expect(calls).toHaveLength(3);
  });

  it("maps thinking schemas to efforts and a request control", async () => {
    const adaptive = model("claude", {
      additionalModelRequestFieldsSchema: {
        properties: {
          thinking: { properties: { type: { enum: ["adaptive", "disabled"] } } },
          output_config: { properties: { effort: { enum: ["low", "high", "bogus"] } } },
          max_tokens: { properties: {}, maximum: 64000 },
        },
      },
    });
    const gpt = model("gpt", {
      additionalModelRequestFieldsSchema: {
        properties: { reasoning: { properties: { effort: { enum: ["low", "medium"] } } } },
      },
    });
    const { fetcher } = fake(() => json({ models: [adaptive, gpt, model("plain")] }));
    const { models } = await listKiroModels({ token: "t", region: "us-east-1", fetcher });
    expect(models[0]).toMatchObject({
      reasoning: { efforts: ["low", "high"], thinking: ["on", "off"] },
      thinkingControl: { mode: "adaptive", suppressWhenOff: true },
    });
    expect(models[1]).toMatchObject({
      reasoning: { efforts: ["low", "medium"], thinking: ["on"] },
      thinkingControl: { mode: "effort", suppressWhenOff: false },
    });
    expect(models[2]?.reasoning).toBeNull();
  });

  it("surfaces service failures as classified errors", async () => {
    const { fetcher } = fake(
      () => new Response('{"__type":"x#ThrottlingException","message":"slow"}', { status: 400 }),
    );
    await expect(
      listKiroModels({ token: "t", region: "us-east-1", fetcher }),
    ).rejects.toMatchObject({
      kind: "rate-limit",
    });
  });
});
