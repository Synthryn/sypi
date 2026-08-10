// Provider failures retain only local category and HTTP status. Remote bodies
// can contain request credentials and must not cross into assistant messages.

import { describe, expect, it, vi } from "vitest";
import { generateImages } from "../src/images.ts";
import type { ImagesContext, ImagesModel } from "../src/types.ts";

// Reproduce the openai SDK APIError shape: makeMessage(status, error, message)
// returns `"403 status code (no body)"` when status is set but the parsed body
// (`error`) is empty/unparsed, while the parsed body itself is kept on `.error`.
class FakeAPIError extends Error {
  status: number;
  error: unknown;
  constructor(status: number, parsedBody: unknown) {
    super(`${status} status code (no body)`);
    this.name = "PermissionDeniedError";
    this.status = status;
    this.error = parsedBody;
  }
}

vi.mock("openai", () => {
  class FakeOpenAI {
    chat = {
      completions: {
        create: () => {
          const promise = Promise.resolve(undefined) as unknown as {
            withResponse: () => Promise<never>;
          };
          promise.withResponse = async () => {
            // 403 from a gateway/proxy carrying the real reason in the body.
            throw new FakeAPIError(403, { error: "blocked by gateway WAF" });
          };
          return promise;
        },
      },
    };
  }
  return { default: FakeOpenAI };
});

describe("provider diagnostic bridge", () => {
  it("does not surface OpenRouter error bodies", async () => {
    const model: ImagesModel<"openrouter-images"> = {
      id: "black-forest-labs/flux.2-pro",
      name: "FLUX.2 Pro",
      api: "openrouter-images",
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      input: ["text", "image"],
      output: ["image"],
      cost: { input: 0.015, output: 0.03, cacheRead: 0, cacheWrite: 0 },
    };
    const context: ImagesContext = {
      input: [{ type: "text", text: "Generate a dog" }],
    };

    const output = await generateImages(model, context, { apiKey: "test" });

    expect(output.stopReason).toBe("error");
    expect(output.errorMessage).toBe(
      "OpenRouter error: provider.response_failed (403) - run /login for this provider, update its API key, or check model access",
    );
    expect(output.errorMessage).not.toContain("blocked by gateway WAF");
  });
});
