import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  readEditableModelsJsonDocument,
  writeEditableModelsJsonDocument,
} from "../src/core/models-json-settings.ts";

describe("models.json settings editor", () => {
  it("masks credentials and preserves them while editing catalog fields", () => {
    const directory = mkdtempSync(join(tmpdir(), "sypi-models-settings-"));
    const path = join(directory, "models.json");
    try {
      writeFileSync(
        path,
        `{
          // comments are accepted by the runtime
          "providers": {
            "custom": {
              "name": "Custom",
              "apiKey": "provider-secret",
              "baseUrl": "https://old.example/v1",
              "headers": {"Authorization": "header-secret", "X-Trace": "one"},
              "models": [{
                "id": "small",
                "headers": {"X-Api-Key": "model-secret", "X-Mode": "fast"}
              }]
            }
          },
        }`,
      );

      const editable = readEditableModelsJsonDocument(path);
      expect(editable.providers.custom.apiKey).toBe("<preserved>");
      expect(editable.providers.custom.headers).toEqual({
        Authorization: "<preserved>",
        "X-Trace": "one",
      });
      expect(editable.providers.custom.baseUrl).toBe("https://old.example/v1");

      editable.providers.custom.baseUrl = "https://new.example/v1";
      if (editable.providers.custom.headers !== undefined) {
        editable.providers.custom.headers["X-Trace"] = "two";
      }
      writeEditableModelsJsonDocument(path, editable);

      const saved = JSON.parse(readFileSync(path, "utf-8")) as {
        providers: {
          custom: {
            apiKey: string;
            baseUrl: string;
            headers: Record<string, string>;
            models: readonly { headers?: Record<string, string> }[];
          };
        };
      };
      expect(saved.providers.custom.baseUrl).toBe("https://new.example/v1");
      expect(saved.providers.custom.apiKey).toBe("provider-secret");
      expect(saved.providers.custom.headers).toEqual({
        Authorization: "header-secret",
        "X-Trace": "two",
      });
      expect(saved.providers.custom.models[0]?.headers).toEqual({
        "X-Api-Key": "model-secret",
        "X-Mode": "fast",
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("refuses credentials typed into the safe editor", () => {
    const directory = mkdtempSync(join(tmpdir(), "sypi-models-settings-"));
    const path = join(directory, "models.json");
    try {
      writeFileSync(path, JSON.stringify({ providers: { custom: { name: "Custom" } } }));
      const editable = readEditableModelsJsonDocument(path);
      editable.providers.custom.apiKey = "new-secret";
      expect(() => writeEditableModelsJsonDocument(path, editable)).toThrow(
        "apiKey is credential-bearing",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
