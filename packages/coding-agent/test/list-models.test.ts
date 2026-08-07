import { InMemoryModelsStore } from "@synthryn/sypi-ai";
import { afterEach, describe, expect, test, vi } from "vitest";
import { listModels } from "../src/cli/list-models.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

async function createRuntime(): Promise<ModelRuntime> {
  return ModelRuntime.create({
    credentials: AuthStorage.inMemory({ openai: { type: "api_key", key: "test-api-key" } }),
    modelsPath: null,
    modelsStore: new InMemoryModelsStore(),
    allowModelNetwork: false,
  });
}

describe("listModels no-match output", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("emits the empty JSON envelope when a search matches nothing", async () => {
    const runtime = await createRuntime();
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await listModels(runtime, { searchPattern: "qqqqqq", output: "json" });

    const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("");
    expect(JSON.parse(stdout)).toEqual({ schemaVersion: 1, models: [] });
  });

  test("keeps the plain no-match notice in text mode", async () => {
    const runtime = await createRuntime();
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await listModels(runtime, { searchPattern: "qqqqqq" });

    const stdout = stdoutSpy.mock.calls.map(([message]) => String(message)).join("");
    expect(stdout).toBe('No models matching "qqqqqq"\n');
  });
});
