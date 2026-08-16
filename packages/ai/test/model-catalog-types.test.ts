import { expect, expectTypeOf, it } from "vitest";
import { envApiKeyAuth } from "../src/auth/helpers.ts";
import { defineProviderDeclarations } from "../src/models.ts";
import { XAI_MODELS } from "../src/providers/xai.models.ts";

it("derives model API, ID, and provider literals from grouped model data", () => {
  expectTypeOf(XAI_MODELS["grok-4.5"].api).toEqualTypeOf<"openai-responses">();
  expectTypeOf(XAI_MODELS["grok-4.5"].id).toEqualTypeOf<"grok-4.5">();
  expectTypeOf(XAI_MODELS["grok-4.5"].provider).toEqualTypeOf<"xai">();
  expectTypeOf(XAI_MODELS["grok-4.6"].api).toEqualTypeOf<"openai-responses">();
  expectTypeOf(XAI_MODELS["grok-4.6"].id).toEqualTypeOf<"grok-4.6">();
  expectTypeOf(XAI_MODELS["grok-4.6"].provider).toEqualTypeOf<"xai">();
  expectTypeOf(XAI_MODELS["grok-4.3"].api).toEqualTypeOf<"openai-completions">();
});

it("keeps catalog identity separate from provider request identity", () => {
  const fastModel = XAI_MODELS["grok-4.6-fast"];

  expect(fastModel.id).toBe("grok-4.6-fast");
  expect(fastModel.requestModelId).toBe("grok-4.6");
  expect(fastModel.requestModelId).not.toBe(fastModel.id);
});

it("requires matching catalog and auth declarations", () => {
  const alphaCatalog = {
    envVars: ["ALPHA_API_KEY"],
    models: [],
    api: {},
  } as const;
  const alphaAuth = {
    name: "Alpha",
    auth: { apiKey: envApiKeyAuth("Alpha API key", alphaCatalog.envVars) },
  } as const;
  const declarations = defineProviderDeclarations({
    catalog: { alpha: alphaCatalog },
    auth: { alpha: alphaAuth },
  });

  expectTypeOf<keyof typeof declarations.catalog>().toEqualTypeOf<"alpha">();
  expectTypeOf<keyof typeof declarations.auth>().toEqualTypeOf<"alpha">();

  const rejectHalfDeclaredProvider = (): void => {
    defineProviderDeclarations({
      catalog: { alpha: alphaCatalog, beta: alphaCatalog },
      // @ts-expect-error beta intentionally lacks an auth declaration
      auth: { alpha: alphaAuth },
    });
    defineProviderDeclarations({
      catalog: { alpha: alphaCatalog },
      auth: {
        alpha: alphaAuth,
        // @ts-expect-error beta intentionally lacks a catalog declaration
        beta: alphaAuth,
      },
    });
  };
  expectTypeOf(rejectHalfDeclaredProvider).toEqualTypeOf<() => void>();
});
