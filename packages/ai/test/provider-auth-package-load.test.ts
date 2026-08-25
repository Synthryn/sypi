import { describe, expect, it, vi } from "vitest";
import {
  loadProviderAuthPackage,
  type Provider,
  type ProviderAuthPackageContext,
  type ProviderAuthPackageReference,
} from "../src/index.ts";

const REFERENCE: ProviderAuthPackageReference = {
  provider: "example",
  name: "Example",
  modes: ["api-key", "oauth"],
  specifier: "/packages/example/provider.ts",
};

function provider(context: ProviderAuthPackageContext): Provider {
  return {
    id: context.provider,
    name: context.name,
    auth: {
      apiKey: { name: "Example API key", resolve: async () => undefined },
      oauth: {
        name: "Example OAuth",
        login: async () => ({ type: "oauth", access: "unused", refresh: "unused", expires: 1 }),
        refresh: async (credential) => credential,
        toAuth: async (credential) => ({ apiKey: credential.access }),
      },
    },
    getModels: () => [],
    stream: () => {
      throw new Error("unused");
    },
    streamSimple: () => {
      throw new Error("unused");
    },
  };
}

describe("provider auth package loader", () => {
  it("materializes a declared provider with only frozen public metadata", async () => {
    let received: ProviderAuthPackageContext | undefined;
    const importer = vi.fn<(specifier: string) => Promise<unknown>>(async () => ({
      default: (context: ProviderAuthPackageContext) => {
        received = context;
        return provider(context);
      },
    }));

    const loaded = await loadProviderAuthPackage(REFERENCE, importer);

    expect(importer).toHaveBeenCalledWith(REFERENCE.specifier);
    expect(loaded.id).toBe("example");
    expect(received).toEqual({
      provider: "example",
      name: "Example",
      modes: ["api-key", "oauth"],
    });
    expect(Object.isFrozen(received)).toBe(true);
    expect(Object.isFrozen(received?.modes)).toBe(true);
    expect(Object.keys(received ?? {})).not.toEqual(
      expect.arrayContaining(["credential", "credentials", "store", "token"]),
    );
  });

  it("rejects a module without a default provider factory", async () => {
    await expect(loadProviderAuthPackage(REFERENCE, async () => ({}))).rejects.toThrow(
      "provider auth package: example has no default factory",
    );
  });

  it("rejects provider identity and credential-mode drift", async () => {
    await expect(
      loadProviderAuthPackage(REFERENCE, async () => ({
        default: (context: ProviderAuthPackageContext) => ({
          ...provider(context),
          id: "other",
        }),
      })),
    ).rejects.toThrow("provider auth package: declared example but loaded other");

    await expect(
      loadProviderAuthPackage({ ...REFERENCE, modes: ["api-key"] }, async () => ({
        default: provider,
      })),
    ).rejects.toThrow("provider auth package: example has an undeclared oauth mode");
  });
});
