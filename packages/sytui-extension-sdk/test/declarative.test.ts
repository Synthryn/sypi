import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION } from "@sytui/spec";

import {
  computeDeclarativePackageDigest,
  DEFAULT_DECLARATIVE_PACKAGE_LIMITS,
  loadDeclarativePackage,
  parseDeclarativePackage,
  type DeclarativeManifest,
  type DeclarativePackage,
  type DeclarativePackageResources,
  type DeclarativeLoaderOptions,
  type LoadedDeclarativePackage,
} from "../src/index.ts";

const SEMANTIC_HASH = "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26";
const RESOURCE_PROFILE = {
  profileId: "default:0.1",
  revision: "0.1" as const,
  memoryBytes: 1,
  stackBytes: 1,
  executionMicros: 1,
  hostCallMicros: 1,
  messageBytes: 1,
  sceneNodes: 2,
  sceneDepth: 2,
  pendingTasks: 0,
  eventsPerSecond: 1,
  outputBytes: 1,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 0,
};

const RESOURCES: DeclarativePackageResources = {
  themes: [
    {
      id: "default",
      mode: "adaptive",
      tokenSetId: "base",
      recipeIds: ["surface"],
      iconSetId: "default",
      keymapId: "main",
    },
  ],
  tokenSets: [{ id: "base", values: { text: "text", surface: "surface" }, aliases: {} }],
  keymaps: [
    {
      id: "main",
      bindings: [{ keys: ["ctrl+k"], command: "open", when: null }],
    },
  ],
  recipes: [
    {
      id: "surface",
      base: { background: "surface" },
      variants: [{ name: "focused", when: "focus", values: { background: "focus" } }],
    },
  ],
  iconSets: [{ id: "default", icons: [{ id: "arrow", unicode: "→", ascii: ">" }] }],
  sceneTemplates: [
    {
      id: "shell",
      root: {
        id: "root",
        kind: "view",
        text: null,
        label: "Shell",
        value: null,
        recipeId: "surface",
        children: [
          {
            id: "title",
            kind: "text",
            text: "SyTUI",
            label: null,
            value: null,
            recipeId: null,
            children: [],
          },
        ],
      },
    },
  ],
};

function makeManifest(
  resources: DeclarativePackageResources = RESOURCES,
  overrides: Partial<DeclarativeManifest> = {},
): DeclarativeManifest {
  return {
    manifestRevision: "0.1",
    packageId: "example.declarative",
    artifactVersion: "1.0.0",
    artifactDigest: computeDeclarativePackageDigest(resources),
    contractId: "sytui.core",
    contractRevision: SYTUI_CORE_REVISION,
    semanticHash: SEMANTIC_HASH,
    contributionId: "example.theme",
    displayName: "Example theme",
    extensionClass: "declarative",
    capabilityRequests: [{ capability: "mouse", required: true, scope: "input" }],
    resourceProfile: RESOURCE_PROFILE,
    stateSchemaRevision: "0",
    platforms: ["universal"],
    licenseExpression: "MIT",
    publisher: { name: "Example", source: "https://example.test/sytui" },
    provenanceDigest: null,
    ...overrides,
  };
}

function makePackage(
  resources: DeclarativePackageResources = RESOURCES,
  source: DeclarativePackage["source"] = { kind: "bundled" },
  overrides: Partial<DeclarativeManifest> = {},
): DeclarativePackage {
  return { manifest: makeManifest(resources, overrides), source, resources };
}

function options(overrides: Partial<DeclarativeLoaderOptions> = {}): DeclarativeLoaderOptions {
  return {
    platform: "darwin",
    profile: "default:0.1",
    capabilities: ["mouse"],
    ...(overrides.contractRange === undefined && overrides.supportedContractRange === undefined
      ? { supportedContractRange: SYTUI_CORE_REVISION }
      : {}),
    ...overrides,
  };
}

function requireLoaded(
  result: ReturnType<typeof loadDeclarativePackage>,
): LoadedDeclarativePackage {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("SyTUI declarative package boundary", () => {
  it("loads immutable themes, tokens, keymaps, recipes, icons, and scenes", () => {
    const result = loadDeclarativePackage(makePackage(), options());

    const loaded = requireLoaded(result);
    expect(loaded.grantedCapabilities).toEqual(["mouse"]);
    expect(Object.isFrozen(loaded.package)).toBe(true);
    expect(Object.isFrozen(loaded.package.resources.themes)).toBe(true);
    expect(loaded.package.resources.sceneTemplates[0]?.root.children[0]?.text).toBe("SyTUI");
  });

  it("rejects cyclic and structurally malformed boundaries", () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    const cycleResult = loadDeclarativePackage(cyclic, options());
    expect(cycleResult).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_CYCLE" } });

    const malformed = makePackage();
    const malformedResult = loadDeclarativePackage(
      {
        ...malformed,
        resources: {
          ...malformed.resources,
          themes: [{ ...malformed.resources.themes[0], extra: true }],
        },
      },
      options(),
    );
    expect(malformedResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });

    let accessorInvoked = false;
    const hostileOptions = options();
    Object.defineProperty(hostileOptions, "platform", {
      enumerable: true,
      get: () => {
        accessorInvoked = true;
        throw new Error("must not run");
      },
    });
    expect(loadDeclarativePackage(makePackage(), hostileOptions)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(accessorInvoked).toBe(false);

    let textProxyRead = false;
    const textProxy = new Proxy(
      {},
      {
        get: () => {
          textProxyRead = true;
          throw new Error("must not run");
        },
      },
    );
    expect(parseDeclarativePackage(textProxy, options())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(textProxyRead).toBe(false);
  });

  it("rejects a changed resource digest and accepts canonical JSON text", () => {
    const packageValue = makePackage();
    const changedResources = {
      ...packageValue.resources,
      tokenSets: [{ id: "base", values: { text: "changed" }, aliases: {} }],
    };
    const digestResult = loadDeclarativePackage(
      { ...packageValue, resources: changedResources },
      options(),
    );
    expect(digestResult).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });

    const textResult = parseDeclarativePackage(JSON.stringify(packageValue), options());
    expect(textResult).toMatchObject({ ok: true });
  });

  it("keeps manifest identity, declarative class, and SPDX license boundaries closed", () => {
    const packageValue = makePackage();
    const componentManifest = { ...packageValue.manifest, extensionClass: "component" as const };
    expect(
      loadDeclarativePackage({ ...packageValue, manifest: componentManifest }, options()),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: { ...packageValue.manifest, licenseExpression: "file://local" },
        },
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        {
          ...packageValue,
          manifest: { ...packageValue.manifest, licenseExpression: "MIT $$$" },
        },
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        makePackage(RESOURCES, { kind: "bundled" }, { semanticHash: "b".repeat(64) }),
        options({ expectedSemanticHash: "b".repeat(64) }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
  });

  it("enforces package and manifest resource limits", () => {
    const result = loadDeclarativePackage(
      makePackage(),
      options({ resourceLimits: { tokenValues: 1 } }),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });

    const oversizedProfile = makePackage(
      RESOURCES,
      { kind: "bundled" },
      {
        resourceProfile: {
          ...RESOURCE_PROFILE,
          memoryBytes: DEFAULT_DECLARATIVE_PACKAGE_LIMITS.memoryBytes + 1,
        },
      },
    );
    const profileResult = loadDeclarativePackage(oversizedProfile, options());
    expect(profileResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
    expect(
      loadDeclarativePackage(makePackage(), options({ resourceLimits: { themes: -1 } })),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(
      loadDeclarativePackage(
        makePackage(
          RESOURCES,
          { kind: "bundled" },
          {
            resourceProfile: { ...RESOURCE_PROFILE, sceneNodes: 1 },
          },
        ),
        options(),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });
    const aliasResources: DeclarativePackageResources = {
      ...RESOURCES,
      tokenSets: [{ id: "base", values: {}, aliases: { text: "surface" } }],
    };
    expect(
      loadDeclarativePackage(
        makePackage(aliasResources),
        options({ resourceLimits: { tokenValues: 0 } }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });
  });

  it("preserves distinct capability scopes from the extension contract", () => {
    const packageValue = makePackage(
      RESOURCES,
      { kind: "bundled" },
      {
        capabilityRequests: [
          { capability: "mouse", required: true, scope: "input" },
          { capability: "mouse", required: false, scope: "hover" },
        ],
      },
    );
    expect(loadDeclarativePackage(packageValue, options())).toMatchObject({
      ok: true,
      value: { grantedCapabilities: ["mouse"] },
    });
  });

  it("refuses unsupported contract ranges, platforms, profiles, and required capabilities", () => {
    expect(
      loadDeclarativePackage(makePackage(), options({ contractRange: ">=0.1 <0.2" })),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_CONTRACT_REVISION_UNSUPPORTED" },
    });
    expect(
      loadDeclarativePackage(
        makePackage(),
        options({ contractRange: "0.2", supportedContractRange: "0.1" }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
    expect(
      loadDeclarativePackage(
        makePackage(RESOURCES, { kind: "bundled" }, { platforms: ["darwin"] }),
        options({ platform: "linux" }),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_PROFILE_UNSUPPORTED" },
    });
    expect(loadDeclarativePackage(makePackage(), options({ profile: "other:0.1" }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_PROFILE_UNSUPPORTED" },
    });
    expect(loadDeclarativePackage(makePackage(), options({ capabilities: [] }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("refuses to infer a contract range when the host omits one", () => {
    const missingRange: DeclarativeLoaderOptions = {
      platform: "darwin",
      profile: "default:0.1",
      capabilities: ["mouse"],
    };

    expect(loadDeclarativePackage(makePackage(), missingRange)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
  });

  it("requires explicit dev mode for mutable local paths", () => {
    const local = makePackage(RESOURCES, { kind: "local", path: "./theme.json" });
    expect(loadDeclarativePackage(local, options())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(loadDeclarativePackage(local, options({ devMode: true }))).toMatchObject({ ok: true });
    expect(
      loadDeclarativePackage(
        makePackage(RESOURCES, { kind: "local", path: "theme\u0000.json" }),
        options({ devMode: true }),
      ),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_MANIFEST_MALFORMED" } });
  });
});
