import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzeWriteIntent,
  CheckpointLifecycle,
  CONTEXT_RED_PCT,
  CONTEXT_WARN_PCT,
  contextFillLevel,
  contextFillPercent,
  EXTENSION_API_VERSION,
  extensionStateDir,
  getSelectListTheme,
  genericToolCard,
  inspectAgentRoster,
  isValidExtensionApiRange,
  listManagedSessions,
  MINIMAL_SOLUTION_RULE,
  parseSypiPackageManifest,
  productStateDir,
  projectStateDir,
  projectStateKey,
  prepareReview,
  readAtomicStateObject,
  remoteAgentRegistry,
  RemoteAgentRegistry,
  satisfiesExtensionApi,
  sessionStyleBlocks,
  TERSE_OUTPUT_RULE,
  updateAtomicStateObject,
  type CheapQueryHost,
  type ContextUsageLike,
  type ExtensionAPI,
  type ExtensionCredentialHost,
  type ExtensionContext,
  type ExtensionOAuthHost,
  type ExtensionOAuthTokens,
  type OverlayFactory,
  type OverlayHost,
  type ProviderCacheStateReceipt,
  type ProviderAuthHost,
  type SypiExtensionManifest,
  type SessionStyleRules,
  type SafeHttpRequest,
  type ThemeColor,
  type UsageSnapshotReader,
} from "../src/extension-api.ts";

const extensionOAuthTokens: ExtensionOAuthTokens = { access: "token" };
const extensionCredentialHost: ExtensionCredentialHost = {
  get: async () => undefined,
  set: async () => undefined,
  delete: async () => false,
};
const extensionOAuthHost: ExtensionOAuthHost = {
  credentials: extensionCredentialHost,
  authorizeDevice: async () => extensionOAuthTokens,
  authorizeCode: async () => extensionOAuthTokens,
  refreshCode: async () => extensionOAuthTokens,
};

const sdkBoardFactory: OverlayFactory<string> = () => ({
  render: () => [],
  invalidate: () => {},
});

const sdkBoardHost: OverlayHost = {
  custom: async <T>(): Promise<T> => {
    throw new Error("unused board host");
  },
};

const sdkCacheReceipt: ProviderCacheStateReceipt = {
  prefix: { algorithm: "sha256" as const, digest: "a".repeat(64) },
  sideRequestId: "b".repeat(32),
  state: "hit" as const,
  cacheRead: 100,
  cacheWrite: 0,
  uncachedInput: 1,
};

const sdkContextUsage: ContextUsageLike = {
  tokens: 70,
  contextWindow: 100,
  percent: null,
};

const sdkStyleRules: SessionStyleRules = { terseOutput: true, minimalSolution: false };
const EXTENSION_API_MODULE = fileURLToPath(new URL("../dist/extension-api.js", import.meta.url));

function createProductRootInChild(directory: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { productStateDir } from ${JSON.stringify(EXTENSION_API_MODULE)}; productStateDir();`,
      ],
      {
        env: { ...process.env, SYPI_CODING_AGENT_DIR: directory },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`product state child failed (${String(code)}): ${stderr}`));
    });
  });
}

const readSdkUsage: UsageSnapshotReader = async (options) => ({
  providers: [
    {
      id: "provider",
      label: "Provider",
      observedAt: 10,
      items: [
        {
          kind: "window",
          name: "fiveHour",
          utilization: options?.refresh === true ? 42 : 41,
          stale: false,
          expired: false,
        },
      ],
    },
  ],
  warnAt: 75,
  criticalAt: 90,
  freshnessMs: 600_000,
});

const hostCredential = "host-secret";
const providerAuthHost: ProviderAuthHost = async (request) => {
  switch (request.op) {
    case "catalog":
      return {
        op: "catalog",
        providers: [
          {
            provider: "provider",
            name: "Provider",
            preferredMethod: "oauth",
            fallbackMethods: ["api-key", "enterprise"],
            risk: "provider approval required",
          },
        ],
      };
    case "status":
      return {
        op: "status",
        status: {
          provider: request.provider,
          configured: hostCredential.length > 0,
          method: "oauth",
        },
      };
    case "authenticate":
      return {
        op: "authenticate",
        status: {
          provider: request.provider,
          configured: true,
          method: request.method ?? "oauth",
        },
      };
    case "remove":
      return { op: "remove", status: { provider: request.provider, configured: false } };
  }
};

const sdkScopedSettingsReader: ExtensionContext["readScopedSettings"] = (name) =>
  name === "notify" ? { enabled: true } : undefined;

const sdkRegistrationSettingsReader: ExtensionAPI["readRegistrationScopedSettings"] = (name) =>
  name === "tracker" ? { readOnly: true } : undefined;

const sdkCheapQuery: CheapQueryHost = async (request) => ({
  status: "ok",
  text: request.prompt,
  receipt: sdkCacheReceipt,
});
const sdkThemeColor: ThemeColor = "accent";
const sdkSafeHttpRequest: SafeHttpRequest = {
  url: "https://public.example/resource",
  headers: {},
  maxBytes: 1024,
};

describe("extension api sdk", () => {
  it("exports the narrow OAuth capability types", () => {
    expect(extensionOAuthHost.credentials).toBe(extensionCredentialHost);
    expect(extensionOAuthTokens.access).toBe("token");
  });

  it("exports the managed-session and remote-agent seams", () => {
    expect(listManagedSessions).toBeTypeOf("function");
    expect(remoteAgentRegistry).toBeInstanceOf(RemoteAgentRegistry);
  });

  const roots: string[] = [];
  const originalStateDir = process.env["SYPI_CODING_AGENT_DIR"];

  afterEach(() => {
    if (originalStateDir === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
    else process.env["SYPI_CODING_AGENT_DIR"] = originalStateDir;
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it("exposes read-only roster inspection without extension deep imports", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-roster-inspection-"));
    roots.push(root);
    const bundled = join(root, "bundled");
    const roster = join(root, "subagents", "roster");
    mkdirSync(bundled, { recursive: true });
    mkdirSync(roster, { recursive: true });
    writeFileSync(join(bundled, "base.md"), "---\nname: base\ntools: read\n---\nbase");
    writeFileSync(join(roster, "review.md"), "---\nname: review\ntools: typo\n---\nreview");

    const result = inspectAgentRoster({
      activeProfile: "personal",
      profileNames: ["personal"],
      toolNames: ["bash"],
      agentDir: root,
      bundledRosterDir: bundled,
    });

    expect(result).toEqual({
      agents: 2,
      issues: ['roster: review.md — unknown tool "typo"'],
    });
    expect(readdirSync(roster)).toEqual(["review.md"]);
  });

  it("exposes checkpoint lifecycle, review, and card seams without deep imports", () => {
    expect(CheckpointLifecycle).toBeTypeOf("function");
    expect(prepareReview).toBeTypeOf("function");
    expect(genericToolCard().target({})).toBe("");
  });

  it("exposes the owned manifest parser and discriminated extension metadata", () => {
    const result = parseSypiPackageManifest(
      JSON.stringify({
        sypi: { extensionApi: `>=${EXTENSION_API_VERSION}`, extensions: ["index.ts"] },
      }),
    );

    expect(result.status).toBe("valid");
    if (result.status !== "valid" || result.manifest.kind !== "extension") {
      throw new Error("expected a valid extension manifest");
    }
    const manifest: SypiExtensionManifest = result.manifest;
    expect(manifest.extensions).toEqual(["index.ts"]);
  });

  it("exposes the exact range grammar enforced by the loader", () => {
    expect(isValidExtensionApiRange(">=0.1 <2.0")).toBe(true);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, ">=0.1 <2.0")).toBe(true);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "~0.1")).toBe(false);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "0.1.0")).toBe(false);
  });

  it("exposes bounded write-intent analysis without executing commands", () => {
    expect(analyzeWriteIntent("printf result > output.txt", "/workspace", [])).toEqual([
      { target: "/workspace/output.txt", reason: "redirection `>`" },
    ]);
    expect(analyzeWriteIntent("printf result", "/workspace", [])).toEqual([]);
  });

  it("exports the named scoped-settings context contract", () => {
    expect(sdkScopedSettingsReader("notify")).toEqual({ enabled: true });
    expect(sdkScopedSettingsReader("sibling")).toBeUndefined();
  });

  it("exports the registration-time scoped-settings contract", () => {
    expect(sdkRegistrationSettingsReader("tracker")).toEqual({ readOnly: true });
    expect(sdkRegistrationSettingsReader("sibling")).toBeUndefined();
  });

  it("exports the host-owned cheap-query contract", async () => {
    expect(await sdkCheapQuery({ prompt: "classify" })).toEqual({
      status: "ok",
      text: "classify",
      receipt: sdkCacheReceipt,
    });
  });

  it("exports the bounded safe HTTP request contract without a deep import", () => {
    expect(sdkSafeHttpRequest.maxBytes).toBe(1024);
  });

  it("exports the complete context-fill contract", () => {
    expect(CONTEXT_WARN_PCT).toBe(70);
    expect(CONTEXT_RED_PCT).toBe(90);
    expect(contextFillPercent(sdkContextUsage)).toBe(70);
    expect(contextFillLevel(CONTEXT_WARN_PCT)).toBe("warn");
  });

  it("exports the shared style contract", () => {
    expect(sessionStyleBlocks(sdkStyleRules)).toEqual([TERSE_OUTPUT_RULE]);
    expect(MINIMAL_SOLUTION_RULE).toContain("Solution scope");
  });

  it("provides a lazy, project-scoped state directory for optional extensions", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-state-"));
    roots.push(root);
    process.env["SYPI_CODING_AGENT_DIR"] = root;
    const cwd = join(root, "project");

    const directory = projectStateDir("tasks", cwd);

    expect(directory).toBe(join(root, "tasks", projectStateKey(cwd)));
    expect(existsSync(directory)).toBe(true);
    expect(() => projectStateDir("../tasks", cwd)).toThrow(/extension state domain/);
  });

  it("repairs permissions for an existing project-scoped state directory", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-state-permissions-"));
    roots.push(root);
    process.env["SYPI_CODING_AGENT_DIR"] = root;
    const cwd = join(root, "project");
    const directory = join(root, "tasks", projectStateKey(cwd));
    mkdirSync(directory, { recursive: true, mode: 0o755 });
    chmodSync(directory, 0o755);

    expect(projectStateDir("tasks", cwd)).toBe(directory);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
  });

  it("provides an isolated global state collection without consulting legacy state", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-global-state-"));
    roots.push(root);
    const stateRoot = join(root, "state");
    const legacyRoot = join(root, ".pi");
    const sentinel = join(legacyRoot, "sentinel");
    mkdirSync(legacyRoot);
    writeFileSync(sentinel, "untouched");
    process.env["SYPI_CODING_AGENT_DIR"] = stateRoot;

    const directory = extensionStateDir("telemetry");

    expect(directory).toBe(join(stateRoot, "telemetry"));
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(readFileSync(sentinel, "utf8")).toBe("untouched");
    expect(existsSync(join(root, ".sypi"))).toBe(false);
  });

  it("exposes the canonical product state root without consulting legacy state", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-product-state-"));
    roots.push(root);
    const stateRoot = join(root, "state");
    const legacyRoot = join(root, ".pi");
    const sentinel = join(legacyRoot, "sentinel");
    mkdirSync(legacyRoot);
    writeFileSync(sentinel, "untouched");
    process.env["SYPI_CODING_AGENT_DIR"] = stateRoot;

    expect(productStateDir()).toBe(stateRoot);
    expect(statSync(stateRoot).mode & 0o777).toBe(0o700);
    expect(readFileSync(sentinel, "utf8")).toBe("untouched");
  });

  it("allows concurrent product start without legacy-state input", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-concurrent-state-"));
    roots.push(root);
    const stateRoot = join(root, "state");
    const legacyRoot = join(root, ".pi");
    const sentinel = join(legacyRoot, "sentinel");
    mkdirSync(legacyRoot);
    writeFileSync(sentinel, "untouched");

    await Promise.all([createProductRootInChild(stateRoot), createProductRootInChild(stateRoot)]);

    expect(statSync(stateRoot).mode & 0o777).toBe(0o700);
    expect(readFileSync(sentinel, "utf8")).toBe("untouched");
  });

  it("writes public SDK state atomically with private permissions", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-atomic-state-"));
    roots.push(root);
    process.env["SYPI_CODING_AGENT_DIR"] = root;
    const path = join(productStateDir(), "sdk-state.json");

    expect(updateAtomicStateObject(path, () => ({ revision: 1 }))).toEqual({ revision: 1 });
    expect(readAtomicStateObject(path)).toEqual({ revision: 1 });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(root)).toEqual(["sdk-state.json"]);
  });

  it("trims the product state override before creating extension state", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-trimmed-state-"));
    roots.push(root);
    // Untrimmed, the padded override is a relative path and leaks state into cwd.
    const leak = join(process.cwd(), "  ");
    roots.push(leak);
    process.env["SYPI_CODING_AGENT_DIR"] = `  ${root}  `;

    const directory = extensionStateDir("telemetry");

    expect(directory).toBe(join(root, "telemetry"));
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(existsSync(leak)).toBe(false);
  });

  it("repairs permissions for an existing global extension state directory", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-extension-global-state-permissions-"));
    roots.push(root);
    process.env["SYPI_CODING_AGENT_DIR"] = root;
    const directory = join(root, "telemetry");
    mkdirSync(directory, { recursive: true, mode: 0o755 });
    chmodSync(directory, 0o755);

    expect(extensionStateDir("telemetry")).toBe(directory);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
  });

  it.each(["", "../telemetry", "Telemetry", "telemetry/logs"])(
    "refuses invalid global state domain %j before creating state",
    (domain) => {
      const root = mkdtempSync(join(tmpdir(), "sypi-extension-invalid-state-"));
      roots.push(root);
      const stateRoot = join(root, "state");
      process.env["SYPI_CODING_AGENT_DIR"] = stateRoot;

      expect(() => extensionStateDir(domain)).toThrow(/extension state domain/);
      expect(existsSync(stateRoot)).toBe(false);
    },
  );

  it("exposes board adapters and a storage-neutral usage snapshot", async () => {
    expect(sdkBoardFactory).toBeTypeOf("function");
    expect(sdkBoardHost).toHaveProperty("custom");
    expect((await readSdkUsage({ refresh: true })).providers[0]?.items[0]).toMatchObject({
      kind: "window",
      utilization: 42,
    });
  });

  it("exposes task UI theme helpers from the extension SDK", () => {
    expect(sdkThemeColor).toBe("accent");
    expect(getSelectListTheme).toBeTypeOf("function");
  });

  it("exposes provider authentication as an opaque host operation", async () => {
    const catalog = await providerAuthHost({ op: "catalog" });
    const authenticated = await providerAuthHost({
      op: "authenticate",
      provider: "provider",
      method: "api-key",
    });

    expect(catalog).toEqual({
      op: "catalog",
      providers: [
        {
          provider: "provider",
          name: "Provider",
          preferredMethod: "oauth",
          fallbackMethods: ["api-key", "enterprise"],
          risk: "provider approval required",
        },
      ],
    });
    expect(authenticated).toEqual({
      op: "authenticate",
      status: { provider: "provider", configured: true, method: "api-key" },
    });
    expect(JSON.stringify([catalog, authenticated])).not.toContain(hostCredential);
  });
});
