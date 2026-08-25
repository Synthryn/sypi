import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findEnvKeys, getEnvApiKey, resolveEnvAuth } from "../src/env-api-keys.ts";

/** Any existing file stands in for an Application Default Credentials file. */
const EXISTING_FILE = fileURLToPath(import.meta.url);

const MASKED_VARS = [
  "GOOGLE_CLOUD_API_KEY",
  "OPENAI_API_KEY",
  "MOONSHOT_API_KEY",
  "MOONSHOT_CN_API_KEY",
] as const;
const originalValues = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of MASKED_VARS) {
    originalValues.set(name, process.env[name]);
    Reflect.deleteProperty(process.env, name);
  }
});

afterEach(() => {
  for (const [name, value] of originalValues) {
    if (value === undefined) {
      Reflect.deleteProperty(process.env, name);
    } else {
      process.env[name] = value;
    }
  }
  originalValues.clear();
});

describe("environment auth resolution", () => {
  it("reports Bedrock role credentials as ambient, not as a key", () => {
    const env = { AWS_PROFILE: "default" };

    expect(resolveEnvAuth("amazon-bedrock", env)).toEqual({ kind: "ambient" });
    expect(getEnvApiKey("amazon-bedrock", env)).toBeUndefined();
  });

  it("reports Vertex application default credentials as ambient, not as a key", () => {
    const env = {
      GOOGLE_APPLICATION_CREDENTIALS: EXISTING_FILE,
      GOOGLE_CLOUD_PROJECT: "test-project",
      GOOGLE_CLOUD_LOCATION: "us-central1",
    };

    expect(resolveEnvAuth("google-vertex", env)).toEqual({ kind: "ambient" });
    expect(getEnvApiKey("google-vertex", env)).toBeUndefined();
  });

  it("prefers an explicit Vertex API key over ambient credentials", () => {
    const env = {
      GOOGLE_CLOUD_API_KEY: "vertex-key",
      GOOGLE_APPLICATION_CREDENTIALS: EXISTING_FILE,
      GOOGLE_CLOUD_PROJECT: "test-project",
      GOOGLE_CLOUD_LOCATION: "us-central1",
    };

    expect(resolveEnvAuth("google-vertex", env)).toEqual({
      kind: "api-key",
      apiKey: "vertex-key",
    });
    expect(getEnvApiKey("google-vertex", env)).toBe("vertex-key");
  });

  it("reports an ordinary API key from its environment variable", () => {
    const env = { OPENAI_API_KEY: "openai-key" };

    expect(resolveEnvAuth("openai", env)).toEqual({ kind: "api-key", apiKey: "openai-key" });
    expect(getEnvApiKey("openai", env)).toBe("openai-key");
  });

  it("keeps the global Moonshot key away from the China endpoint", () => {
    const env = { MOONSHOT_API_KEY: "moonshot-global-not-a-real-key" };

    expect(findEnvKeys("moonshotai", env)).toEqual(["MOONSHOT_API_KEY"]);
    expect(resolveEnvAuth("moonshotai-cn", env)).toEqual({ kind: "none" });
    expect(getEnvApiKey("moonshotai-cn", env)).toBeUndefined();
  });

  it("reads the China Moonshot key from its own variable", () => {
    const env = { MOONSHOT_CN_API_KEY: "moonshot-cn-not-a-real-key" };

    expect(findEnvKeys("moonshotai-cn", env)).toEqual(["MOONSHOT_CN_API_KEY"]);
    expect(getEnvApiKey("moonshotai-cn", env)).toBe("moonshot-cn-not-a-real-key");
    expect(getEnvApiKey("moonshotai", env)).toBeUndefined();
  });

  it("reports nothing when neither a key nor ambient credentials exist", () => {
    expect(resolveEnvAuth("openai")).toEqual({ kind: "none" });
    expect(getEnvApiKey("openai")).toBeUndefined();
    expect(
      resolveEnvAuth("google-vertex", {
        GOOGLE_APPLICATION_CREDENTIALS: EXISTING_FILE,
        GOOGLE_CLOUD_PROJECT: "test-project",
      }),
    ).toEqual({ kind: "none" });
  });
});
