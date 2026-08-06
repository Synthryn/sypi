import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

const EntryListSchema = Type.Array(Type.String({ minLength: 1, pattern: "\\S" }), {
  minItems: 1,
});

const ProviderAuthEntrySchema = Type.Object(
  {
    provider: Type.String({ minLength: 1, pattern: "\\S" }),
    name: Type.String({ minLength: 1, pattern: "\\S" }),
    modes: Type.Array(Type.Union([Type.Literal("api-key"), Type.Literal("oauth")]), {
      minItems: 1,
      uniqueItems: true,
    }),
    entry: Type.String({ minLength: 1, pattern: "\\S" }),
  },
  { additionalProperties: false },
);

const ProductManifestSchema = Type.Object(
  { stateDir: Type.Literal(".sypi") },
  { additionalProperties: false },
);

const ExtensionManifestSchema = Type.Object(
  {
    extensionApi: Type.String({ minLength: 1, pattern: "\\S" }),
    extensions: Type.Optional(EntryListSchema),
    providerAuth: Type.Optional(Type.Array(ProviderAuthEntrySchema, { minItems: 1 })),
    skills: Type.Optional(EntryListSchema),
    prompts: Type.Optional(EntryListSchema),
    themes: Type.Optional(EntryListSchema),
    tags: Type.Optional(Type.Array(Type.String({ minLength: 1, pattern: "\\S" }))),
    /**
     * Core membership is a catalog property, not a manifest property the
     * product enforces; the grammar is validated fail-closed so a malformed
     * declaration (anything but a boolean) cannot be silently misread.
     */
    core: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

const ResourceManifestSchema = Type.Object(
  {
    skills: Type.Optional(EntryListSchema),
    prompts: Type.Optional(EntryListSchema),
    themes: Type.Optional(EntryListSchema),
  },
  { additionalProperties: false },
);

type ProductManifestFields = Static<typeof ProductManifestSchema>;
type ExtensionManifestFields = Static<typeof ExtensionManifestSchema>;
type ResourceManifestFields = Static<typeof ResourceManifestSchema>;

export type SypiProductManifest = ProductManifestFields & {
  readonly kind: "product";
};

export type SypiExtensionManifest = ExtensionManifestFields & {
  readonly kind: "extension";
};

export type SypiResourceManifest = ResourceManifestFields & {
  readonly kind: "resources";
};

export type SypiPackageManifest =
  | SypiProductManifest
  | SypiExtensionManifest
  | SypiResourceManifest;

export type SypiManifestIssue =
  | "invalid-json"
  | "invalid-package"
  | "invalid-sypi"
  | "legacy-namespace"
  | "mixed-kinds"
  | "missing-extension-api"
  | "missing-extensions"
  | "unsafe-entry";

export type SypiManifestResult =
  | {
      readonly status: "absent";
      readonly packageJson: Readonly<Record<string, unknown>>;
    }
  | {
      readonly status: "valid";
      readonly packageJson: Readonly<Record<string, unknown>>;
      readonly manifest: SypiPackageManifest;
    }
  | {
      readonly status: "invalid";
      readonly issue: SypiManifestIssue;
    };

const OPTIONAL_KEYS = [
  "extensionApi",
  "extensions",
  "providerAuth",
  "skills",
  "prompts",
  "themes",
  "tags",
  "core",
] as const;
const RESOURCE_KEYS = ["skills", "prompts", "themes"] as const;
const ENTRY_KEYS = ["extensions", ...RESOURCE_KEYS] as const;
const LEGACY_NAMESPACE_KEYS = ["pi", "piConfig", "sypiConfig"] as const;
const URI_SCHEME = /^[A-Za-z][A-Za-z\d+.-]*:/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeManifestEntry(entry: string): boolean {
  let path = entry;
  while (path.startsWith("!")) path = path.slice(1);
  if (
    path === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes("..") ||
    URI_SCHEME.test(path)
  ) {
    return false;
  }
  return true;
}

function isSafeProviderAuthEntry(entry: string): boolean {
  return (
    !entry.startsWith("!") &&
    !entry.startsWith("+") &&
    !entry.startsWith("-") &&
    !["*", "?", "[", "]", "{", "}"].some((character) => entry.includes(character)) &&
    isSafeManifestEntry(entry)
  );
}

function hasSafeManifestEntries(manifest: Readonly<Record<string, unknown>>): boolean {
  const resourceEntriesSafe = ENTRY_KEYS.every((key) => {
    const entries = manifest[key];
    return (
      entries === undefined ||
      (Array.isArray(entries) &&
        entries.every((entry) => typeof entry === "string" && isSafeManifestEntry(entry)))
    );
  });
  if (!resourceEntriesSafe) return false;
  const providerAuth = manifest["providerAuth"];
  return (
    providerAuth === undefined ||
    (Array.isArray(providerAuth) &&
      providerAuth.every(
        (entry) =>
          isRecord(entry) &&
          typeof entry["entry"] === "string" &&
          isSafeProviderAuthEntry(entry["entry"]),
      ))
  );
}

export function parseSypiPackageManifest(serialized: string): SypiManifestResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    return { status: "invalid", issue: "invalid-json" };
  }

  if (!isRecord(parsed)) return { status: "invalid", issue: "invalid-package" };
  const packageJson: Readonly<Record<string, unknown>> = parsed;
  if (LEGACY_NAMESPACE_KEYS.some((key) => Object.hasOwn(packageJson, key))) {
    return { status: "invalid", issue: "legacy-namespace" };
  }
  if (!Object.hasOwn(packageJson, "sypi")) return { status: "absent", packageJson };

  const manifest = packageJson["sypi"];
  if (!isRecord(manifest)) return { status: "invalid", issue: "invalid-sypi" };

  if (Object.hasOwn(manifest, "stateDir")) {
    if (OPTIONAL_KEYS.some((key) => Object.hasOwn(manifest, key))) {
      return { status: "invalid", issue: "mixed-kinds" };
    }
    if (!Check(ProductManifestSchema, manifest)) {
      return { status: "invalid", issue: "invalid-sypi" };
    }
    return { status: "valid", packageJson, manifest: { kind: "product", ...manifest } };
  }

  const declaresApi = Object.hasOwn(manifest, "extensionApi");
  const declaresExtensions = Object.hasOwn(manifest, "extensions");
  const declaresProviderAuth = Object.hasOwn(manifest, "providerAuth");
  if (declaresApi || declaresExtensions || declaresProviderAuth) {
    if (!declaresApi) return { status: "invalid", issue: "missing-extension-api" };
    if (!declaresExtensions && !declaresProviderAuth) {
      return { status: "invalid", issue: "missing-extensions" };
    }
    if (!Check(ExtensionManifestSchema, manifest)) {
      return { status: "invalid", issue: "invalid-sypi" };
    }
    if (!hasSafeManifestEntries(manifest)) {
      return { status: "invalid", issue: "unsafe-entry" };
    }
    return { status: "valid", packageJson, manifest: { kind: "extension", ...manifest } };
  }

  if (
    !RESOURCE_KEYS.some((key) => Object.hasOwn(manifest, key)) ||
    !Check(ResourceManifestSchema, manifest)
  ) {
    return { status: "invalid", issue: "invalid-sypi" };
  }
  if (!hasSafeManifestEntries(manifest)) {
    return { status: "invalid", issue: "unsafe-entry" };
  }
  return { status: "valid", packageJson, manifest: { kind: "resources", ...manifest } };
}

export type SypiProductPackageMetadata = {
  readonly name: string;
  readonly version: string;
  readonly sypi: ProductManifestFields;
};

export class InvalidSypiProductMetadataError extends Error {
  override readonly name = "InvalidSypiProductMetadataError";
}

export function requireSypiProductPackageMetadata(serialized: string): SypiProductPackageMetadata {
  const result = parseSypiPackageManifest(serialized);
  if (result.status !== "valid" || result.manifest.kind !== "product") {
    throw new InvalidSypiProductMetadataError(
      "invalid product package manifest - set sypi.stateDir to .sypi and provide name and version",
    );
  }
  const name = result.packageJson["name"];
  const version = result.packageJson["version"];
  if (
    typeof name !== "string" ||
    name.trim() === "" ||
    typeof version !== "string" ||
    version.trim() === ""
  ) {
    throw new InvalidSypiProductMetadataError(
      "invalid product package manifest - set sypi.stateDir to .sypi and provide name and version",
    );
  }
  return { name, version, sypi: { stateDir: result.manifest.stateDir } };
}
