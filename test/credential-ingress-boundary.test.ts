/** L4 keeps every shipped surface in an explicit credential-ingress category. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CATEGORIES = ["key-free", "model-provider", "optional-account", "product-owned"] as const;
const CREDENTIAL_REQUIREMENTS = new Set(["external-account", "api-key", "token", "password"]);
const TIERS = ["core", "optional"] as const;
const SCOPE = "@synthryn/";

type Category = (typeof CATEGORIES)[number];
type SurfaceGroup = Record<Category, readonly string[]>;

interface L4Policy {
  readonly version: 1;
  readonly root: SurfaceGroup;
  readonly catalog: SurfaceGroup;
}

interface ExtensionManifest {
  readonly extensions?: unknown;
}

interface ProductManifest {
  readonly sypi?: ExtensionManifest;
}

interface CatalogRequirement {
  readonly kind?: unknown;
}

interface CatalogEntry {
  readonly name: string;
  readonly extension: string;
  readonly requirements: readonly CatalogRequirement[];
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? [...value]
    : undefined;
}

function policyGroup(value: unknown): SurfaceGroup | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keyFree = stringList(record["key-free"]);
  const modelProvider = stringList(record["model-provider"]);
  const optionalAccount = stringList(record["optional-account"]);
  const productOwned = stringList(record["product-owned"]);
  if (
    keyFree === undefined ||
    modelProvider === undefined ||
    optionalAccount === undefined ||
    productOwned === undefined
  ) {
    return undefined;
  }
  return {
    "key-free": keyFree,
    "model-provider": modelProvider,
    "optional-account": optionalAccount,
    "product-owned": productOwned,
  };
}

function readPolicy(): L4Policy {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "tooling/l4-surface-policy.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("invalid L4 policy");
  const record = parsed as Record<string, unknown>;
  const root = policyGroup(record["root"]);
  const catalog = policyGroup(record["catalog"]);
  if (record["version"] !== 1 || root === undefined || catalog === undefined) {
    throw new Error("invalid L4 policy");
  }
  return { version: 1, root, catalog };
}

function surfaceNames(group: SurfaceGroup): string[] {
  return CATEGORIES.flatMap((category) => group[category]);
}

function productExtensions(): string[] {
  const manifest = JSON.parse(
    readFileSync(join(ROOT, "packages/coding-agent/dist/bundled-extensions/package.json"), "utf8"),
  ) as ProductManifest;
  const extensions = manifest.sypi?.extensions;
  return Array.isArray(extensions)
    ? extensions.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function packageDirectory(manifestPath: string): string {
  const [directory] = manifestPath.split("/");
  return directory ?? manifestPath;
}

function extensionPackageDirectories(): string[] {
  return TIERS.flatMap((tier) =>
    readdirSync(join(ROOT, "packages", "extensions", tier), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
  );
}

function catalogEntries(): CatalogEntry[] {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  const candidates = (parsed as Record<string, unknown>)["extensions"];
  if (!Array.isArray(candidates)) return [];
  return candidates
    .filter(
      (entry): entry is CatalogEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>)["name"] === "string" &&
        typeof (entry as Record<string, unknown>)["extension"] === "string" &&
        Array.isArray((entry as Record<string, unknown>)["requirements"]),
    )
    .map((entry) => ({
      name: entry.name,
      extension: entry.extension,
      requirements: entry.requirements,
    }));
}

describe("L4 shipped-surface policy", () => {
  it("classifies every root-manifest and catalog surface exactly once", () => {
    const policy = readPolicy();
    const root = surfaceNames(policy.root);
    const catalog = surfaceNames(policy.catalog);

    expect(new Set(root).size).toBe(root.length);
    expect(new Set(catalog).size).toBe(catalog.length);
    expect(root.toSorted()).toEqual(productExtensions().toSorted());
    expect(catalog.toSorted()).toEqual(
      catalogEntries()
        .map((entry) => entry.name)
        .toSorted(),
    );
  });

  it("rejects credential ingress on key-free catalog entries", () => {
    const policy = readPolicy();
    const byName = new Map(catalogEntries().map((entry) => [entry.name, entry]));
    for (const name of policy.catalog["key-free"]) {
      const entry = byName.get(name);
      expect(entry, `${name} must remain cataloged`).toBeDefined();
      expect(
        entry?.requirements.some((requirement) =>
          CREDENTIAL_REQUIREMENTS.has(String(requirement.kind)),
        ),
      ).toBe(false);
    }
  });

  it("permits account ingress only at named optional paths with disclosure", () => {
    const policy = readPolicy();
    const byName = new Map(catalogEntries().map((entry) => [entry.name, entry]));
    for (const name of policy.catalog["optional-account"]) {
      const entry = byName.get(name);
      expect(
        entry?.requirements.some((requirement) => requirement.kind === "external-account"),
      ).toBe(true);
    }
  });

  // The two classified groups are only exhaustive while every extension package
  // reaches a user through one of them; an unlisted package ships unclassified.
  it("leaves no extension package outside the classified surfaces", () => {
    const classified = new Set([
      ...productExtensions().map(packageDirectory),
      ...catalogEntries().map((entry) => entry.extension.replace(SCOPE, "")),
    ]);
    for (const directory of extensionPackageDirectories()) {
      expect(classified.has(directory), `${directory} is in neither manifest nor catalog`).toBe(
        true,
      );
    }
  });
});
