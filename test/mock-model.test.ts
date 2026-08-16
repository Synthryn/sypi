import { afterEach, describe, expect, it } from "vitest";
import { startMockModel, type MockModel } from "./bench/harness/mock-model.ts";

const models: MockModel[] = [];

async function message(model: MockModel, label: string): Promise<Response> {
  return fetch(`${model.url}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-mock-label": label },
    body: JSON.stringify({ model: "mock-model", messages: [{ role: "user", content: label }] }),
  });
}

afterEach(async () => {
  await Promise.all(models.splice(0).map((model) => model.close()));
});

describe("mock model scripts", () => {
  it("consumes partial streams, failures, malformed events, and request records in order", async () => {
    const model = await startMockModel({
      responses: [
        { text: "ignored", stream: { textChunks: ["first ", "second"], paceMs: 0 } },
        { failure: { status: 429, message: "slow down", retryAfterMs: 1_500 } },
        { stream: { malformedEventData: "{not-json" } },
      ],
    });
    models.push(model);

    const streamed = await message(model, "stream");
    expect(streamed.status).toBe(200);
    const stream = await streamed.text();
    expect(stream).toContain('"text":"first "');
    expect(stream).toContain('"text":"second"');

    const failed = await message(model, "failure");
    expect(failed.status).toBe(429);
    expect(failed.headers.get("retry-after")).toBe("2");
    await expect(failed.json()).resolves.toMatchObject({ error: { message: "slow down" } });

    const malformed = await message(model, "malformed");
    expect(await malformed.text()).toContain("data: {not-json");
    expect(model.requests).toMatchObject([
      { attempt: 1, method: "POST", path: "/v1/messages", outcome: "completed" },
      { attempt: 2, headers: { "x-mock-label": "failure" }, outcome: "failed" },
      { attempt: 3, outcome: "malformed" },
    ]);
  });

  it("holds a scripted stream after a selected delta and then completes", async () => {
    const model = await startMockModel({
      responses: [
        {
          text: "ignored",
          stream: {
            textChunks: ["before", "after"],
            stallAfterTextChunks: 1,
            stallMs: 1,
            paceMs: 0,
          },
        },
      ],
    });
    models.push(model);

    const response = await message(model, "stall");
    expect(await response.text()).toContain('"text":"after"');
    expect(model.requests[0]).toMatchObject({ outcome: "stalled" });
  });
});
