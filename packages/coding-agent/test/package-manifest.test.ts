import { describe, expect, it } from "vitest";
import {
  parseSypiPackageManifest,
  requireSypiProductPackageMetadata,
} from "../src/core/package-manifest.ts";

function parse(value: unknown): ReturnType<typeof parseSypiPackageManifest> {
  return parseSypiPackageManifest(JSON.stringify(value));
}

describe("sypi package manifest", () => {
  it("parses product metadata", () => {
    const result = parse({ name: "host", sypi: { stateDir: ".sypi" } });

    expect(result.status).toBe("valid");
    if (result.status !== "valid") return;
    expect(result.manifest).toEqual({ kind: "product", stateDir: ".sypi" });
    expect(result.packageJson["name"]).toBe("host");
  });

  it("parses extension metadata with additional resources", () => {
    const result = parse({
      sypi: {
        extensionApi: ">=0.1 <1.0",
        extensions: ["index.ts"],
        skills: ["skills/*"],
        prompts: ["prompts/*.md"],
        themes: ["themes/*.json"],
      },
    });

    expect(result.status).toBe("valid");
    if (result.status !== "valid") return;
    expect(result.manifest.kind).toBe("extension");
  });

  it("parses a boolean core flag on an extension manifest", () => {
    const flagged = parse({
      sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], core: true },
    });
    expect(flagged.status).toBe("valid");
    if (flagged.status !== "valid") return;
    expect(flagged.manifest.kind).toBe("extension");
    expect(flagged.manifest).toMatchObject({ core: true });

    const unflagged = parse({
      sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] },
    });
    expect(unflagged.status).toBe("valid");
    if (unflagged.status !== "valid") return;
    expect(unflagged.manifest.kind).toBe("extension");
    expect((unflagged.manifest as { core?: boolean }).core).toBeUndefined();
  });

  it.each([
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], core: "yes" } },
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], core: 1 } },
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], core: "true" } },
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], core: [] } },
  ])("refuses a malformed core flag fail-closed: $sypi", (value) => {
    expect(parse(value).status).toBe("invalid");
  });

  it("refuses a core flag on a product or resource manifest", () => {
    expect(parse({ sypi: { stateDir: ".sypi", core: true } })).toEqual({
      status: "invalid",
      issue: "mixed-kinds",
    });
    expect(parse({ sypi: { skills: ["skills"], core: true } }).status).toBe("invalid");
  });

  it("accepts declared sypi tags on an extension manifest", () => {
    const result = parse({
      sypi: {
        extensionApi: ">=0.1",
        extensions: ["index.ts"],
        tags: ["search", "workflow"],
      },
    });

    expect(result.status).toBe("valid");
    if (result.status !== "valid") return;
    expect(result.manifest).toMatchObject({ tags: ["search", "workflow"] });
  });

  it.each([
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], tags: [""] } },
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], tags: [" "] } },
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], tags: ["ok", ""] } },
    { sypi: { extensionApi: ">=0.1", extensions: ["index.ts"], tags: ["ok", " "] } },
  ])("refuses empty or whitespace-only sypi tags fail-closed: $sypi", (value) => {
    expect(parse(value).status).toBe("invalid");
  });

  it("refuses sypi tags alongside a product stateDir as mixed kinds", () => {
    expect(parse({ sypi: { stateDir: ".sypi", tags: ["search"] } })).toEqual({
      status: "invalid",
      issue: "mixed-kinds",
    });
  });

  it("does not honor sypi tags on a resources manifest", () => {
    expect(parse({ sypi: { skills: ["skills"], tags: ["search"] } }).status).toBe("invalid");
  });

  it("parses an auth-only package declaration without importing its entry", () => {
    const result = parse({
      sypi: {
        extensionApi: ">=0.2 <0.3",
        providerAuth: [
          {
            provider: "example",
            name: "Example",
            modes: ["api-key", "oauth"],
            entry: "provider.ts",
          },
        ],
      },
    });

    expect(result.status).toBe("valid");
    if (result.status !== "valid") return;
    expect(result.manifest).toMatchObject({
      kind: "extension",
      providerAuth: [{ provider: "example", entry: "provider.ts" }],
    });
  });

  it("accepts portable package-relative paths and patterns", () => {
    const result = parse({
      sypi: {
        extensionApi: ">=0.1",
        extensions: ["./index.ts", "~entry.ts", "~/entry.ts", "extensions/**/*.ts"],
        skills: ["skills/*", "!**/skip"],
      },
    });

    expect(result.status).toBe("valid");
  });

  it.each([{ skills: ["skills"] }, { prompts: ["prompts/*.md"] }, { themes: ["themes/*.json"] }])(
    "parses resource-only metadata: $sypi",
    (sypi) => {
      const result = parse({ sypi });

      expect(result.status).toBe("valid");
      if (result.status !== "valid") return;
      expect(result.manifest.kind).toBe("resources");
    },
  );

  it("treats an unrelated package namespace as absent", () => {
    const result = parse({ name: "generic", notSypi: { extensions: ["index.ts"] } });

    expect(result).toMatchObject({ status: "absent" });
  });

  it.each(["pi", "piConfig", "sypiConfig"])("refuses the legacy %s namespace", (namespace) => {
    expect(parse({ [namespace]: { extensions: ["index.ts"] } })).toEqual({
      status: "invalid",
      issue: "legacy-namespace",
    });
  });

  it.each(["pi", "piConfig", "sypiConfig"])(
    "refuses the legacy %s namespace beside owned metadata",
    (namespace) => {
      expect(
        parse({
          [namespace]: { extensions: ["index.ts"] },
          sypi: { extensionApi: ">=0.1", extensions: ["index.ts"] },
        }),
      ).toEqual({ status: "invalid", issue: "legacy-namespace" });
    },
  );

  it.each(["{", "null", "[]"])("refuses invalid package JSON: %s", (serialized) => {
    const result = parseSypiPackageManifest(serialized);

    expect(result.status).toBe("invalid");
  });

  it.each([
    { sypi: null },
    { sypi: [] },
    { sypi: {} },
    { sypi: { unknown: true } },
    { sypi: { stateDir: "state" } },
    { sypi: { stateDir: ".sypi", skills: ["skills"] } },
    { sypi: { extensionApi: ">=0.1" } },
    { sypi: { extensions: ["index.ts"] } },
    { sypi: { extensionApi: "", extensions: ["index.ts"] } },
    { sypi: { extensionApi: ">=0.1", extensions: [] } },
    { sypi: { extensionApi: ">=0.1", extensions: [""] } },
    { sypi: { extensionApi: ">=0.1", extensions: [1] } },
    { sypi: { extensionApi: ">=0.1", providerAuth: [] } },
    { sypi: { extensionApi: ">=0.1", providerAuth: [{ provider: "example" }] } },
    {
      sypi: {
        extensionApi: ">=0.1",
        providerAuth: [
          { provider: "example", name: "Example", modes: ["api-key"], entry: "providers/*.ts" },
        ],
      },
    },
    { sypi: { skills: [] } },
  ])("refuses malformed owned metadata: $sypi", (value) => {
    expect(parse(value).status).toBe("invalid");
  });

  it("classifies incomplete extension declarations", () => {
    expect(parse({ sypi: { extensions: ["index.ts"] } })).toEqual({
      status: "invalid",
      issue: "missing-extension-api",
    });
    expect(parse({ sypi: { extensionApi: ">=0.1" } })).toEqual({
      status: "invalid",
      issue: "missing-extensions",
    });
  });

  it.each([
    "/tmp/entry.ts",
    "../entry.ts",
    "src/../../entry.ts",
    "!../entry.ts",
    "https://example.test/entry.ts",
    "file:///tmp/entry.ts",
    "C:/extensions/entry.ts",
    "C:\\extensions\\entry.ts",
    "\\\\server\\share\\entry.ts",
    "src\\..\\entry.ts",
  ])("refuses unsafe extension entry %j", (entry) => {
    expect(parse({ sypi: { extensionApi: ">=0.1", extensions: [entry] } })).toEqual({
      status: "invalid",
      issue: "unsafe-entry",
    });
  });

  it.each(["../provider.ts", "/tmp/provider.ts", "providers/*.ts"])(
    "refuses unsafe provider auth entry %j",
    (entry) => {
      expect(
        parse({
          sypi: {
            extensionApi: ">=0.1",
            providerAuth: [{ provider: "example", name: "Example", modes: ["oauth"], entry }],
          },
        }),
      ).toEqual({ status: "invalid", issue: "unsafe-entry" });
    },
  );

  it.each(["/tmp/skill", "../skill", "https://example.test/skill", "C:\\skills"])(
    "refuses unsafe resource entry %j",
    (entry) => {
      expect(parse({ sypi: { skills: [entry] } })).toEqual({
        status: "invalid",
        issue: "unsafe-entry",
      });
    },
  );
});

describe("product package metadata", () => {
  it("returns only validated build metadata", () => {
    expect(
      requireSypiProductPackageMetadata(
        JSON.stringify({ name: "@example/host", version: "1.2.3", sypi: { stateDir: ".sypi" } }),
      ),
    ).toEqual({
      name: "@example/host",
      version: "1.2.3",
      sypi: { stateDir: ".sypi" },
    });
  });

  it.each([
    {},
    { name: "host", sypi: { stateDir: ".sypi" } },
    { version: "1.0.0", sypi: { stateDir: ".sypi" } },
    { name: "", version: "1.0.0", sypi: { stateDir: ".sypi" } },
    { name: "host", version: "", sypi: { stateDir: ".sypi" } },
    { name: "host", version: "1.0.0", sypi: { stateDir: "state" } },
    { name: "host", version: "1.0.0", sypi: { skills: ["skills"] } },
  ])("refuses incomplete or non-product build metadata", (value) => {
    expect(() => requireSypiProductPackageMetadata(JSON.stringify(value))).toThrow(
      "invalid product package manifest",
    );
  });
});
