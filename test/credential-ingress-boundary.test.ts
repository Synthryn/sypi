/** Credential-ingress extensions remain source-only until their integration is key-free. */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const CREDENTIAL_INGRESS_SOURCES = [
  "extensions/sypi-mysql/index.ts",
  "extensions/sypi-notify/index.ts",
  "extensions/sypi-diagnostics/index.ts",
] as const;
type CredentialIngressSource = (typeof CREDENTIAL_INGRESS_SOURCES)[number];
const CREDENTIAL_INGRESS_EXTENSIONS = new Set(
  CREDENTIAL_INGRESS_SOURCES.map((source) => basename(dirname(source))),
);

function isCredentialIngressSource(source: string): source is CredentialIngressSource {
  return CREDENTIAL_INGRESS_SOURCES.some((candidate) => candidate === source);
}

interface ExtensionManifest {
  readonly extensions?: unknown;
}

interface ProductManifest {
  readonly pi?: ExtensionManifest;
  readonly sypi?: ExtensionManifest;
}

interface CatalogEntry {
  readonly extension: string;
  readonly source: { readonly path?: string };
}

function productExtensions(): string[] {
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as ProductManifest;
  const extensions = manifest.sypi?.extensions ?? manifest.pi?.extensions;
  return Array.isArray(extensions)
    ? extensions.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function catalogEntries(): CatalogEntry[] {
  const parsed = JSON.parse(readFileSync(join(ROOT, "extensions/sypi-ext/index.json"), "utf8")) as {
    extensions?: unknown;
  };
  return Array.isArray(parsed.extensions)
    ? parsed.extensions.filter(
        (entry): entry is CatalogEntry =>
          typeof entry === "object" &&
          entry !== null &&
          "extension" in entry &&
          typeof entry.extension === "string" &&
          "source" in entry &&
          typeof entry.source === "object" &&
          entry.source !== null,
      )
    : [];
}

describe("credential-ingress shipped surface", () => {
  it("keeps MySQL, notifications, and diagnostics source-only", () => {
    const shipped = productExtensions();
    const catalog = catalogEntries();

    expect(shipped.filter(isCredentialIngressSource)).toEqual([]);
    expect(
      catalog.filter(
        (entry) =>
          CREDENTIAL_INGRESS_EXTENSIONS.has(entry.extension) ||
          CREDENTIAL_INGRESS_EXTENSIONS.has(basename(entry.source.path ?? "")),
      ),
    ).toEqual([]);
  });

  it("retains the hermetic behavior tests beside each source-only path", () => {
    for (const source of CREDENTIAL_INGRESS_SOURCES) {
      expect(existsSync(join(ROOT, dirname(source), "test.ts"))).toBe(true);
    }
  });
});
