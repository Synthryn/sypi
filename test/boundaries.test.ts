import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const temporary: string[] = [];

const BASELINE = {
  boxDrawing: {},
  widthMath: {},
  extensionCoreImportCeiling: 1,
  extensionCoreImports: { "extensions/allowed.ts::../../core/allowed.ts": 1 },
  rootRuntimeFiles: ["core/allowed.ts", "extensions/allowed.ts"],
} as const;

function boundaryTree(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-boundaries-"));
  temporary.push(root);
  mkdirSync(join(root, "core"));
  mkdirSync(join(root, "extensions"));
  mkdirSync(join(root, "packages/extensions/core"), { recursive: true });
  mkdirSync(join(root, "packages/extensions/optional"), { recursive: true });
  mkdirSync(join(root, "scripts"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      workspaces: ["packages/extensions/core/*", "packages/extensions/optional/*"],
    }),
  );
  writeFileSync(join(root, "scripts/check-boundaries-allowlist.json"), JSON.stringify(BASELINE));
  writeFileSync(join(root, "core/allowed.ts"), "export {};\n");
  writeFileSync(join(root, "extensions/allowed.ts"), 'import "../../core/allowed.ts";\n');
  return root;
}

function addOptionalPackage(root: string, source: string): void {
  const packageDir = join(root, "packages/extensions/optional/provider");
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "provider" }));
  writeFileSync(join(packageDir, "index.ts"), source);
}

function check(root: string): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/check-boundaries.ts"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, SYPI_BOUNDARIES_ROOT: root },
  });
}

afterEach(() => {
  while (temporary.length > 0) {
    const dir = temporary.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("check-boundaries extension core-import ratchet", () => {
  it("accepts exactly frozen direct core-import sites", () => {
    const root = boundaryTree();
    expect(check(root).status).toBe(0);
  });

  it("refuses a new direct core import with SDK remedy", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "extensions/new.ts"), 'import "../../core/new.ts";\n');
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("extension deep-imports product core");
    expect(result.stderr).toContain("@synthryn/sypi-coding-agent/extension-api");
  });

  it("refuses a direct core import from an extension contract test", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "extensions/new.test.ts"), 'import "../../core/new.ts";\n');
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("extensions/new.test.ts");
    expect(result.stderr).toContain("extension deep-imports product core");
  });

  it("refuses a new root runtime file without an import", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "core/new.ts"), "export {};\n");
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("root runtime file is new");
    expect(result.stderr).toContain("packages/extensions/core/");
  });

  it("refuses a dead allowlist entry", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "extensions/allowed.ts"), "export {};\n");
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("stale extension core-import allowlist entry");
  });

  it("refuses an allowlist that grows without an explicit new ceiling", () => {
    const root = boundaryTree();
    writeFileSync(
      join(root, "scripts/check-boundaries-allowlist.json"),
      JSON.stringify({
        boxDrawing: {},
        widthMath: {},
        extensionCoreImportCeiling: 1,
        extensionCoreImports: {
          "extensions/allowed.ts::../../core/allowed.ts": 1,
          "extensions/new.ts::../../core/new.ts": 1,
        },
        rootRuntimeFiles: BASELINE.rootRuntimeFiles,
      }),
    );
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must equal current allowlist count");
  });

  it("fails new or increased oversize advisory debt", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "core/too-big.ts"), "\n".repeat(601));

    const newDebt = check(root);
    expect(newDebt.status).toBe(1);
    expect(newDebt.stderr).toContain("new oversize advisory debt");

    writeFileSync(
      join(root, "scripts/check-boundaries-allowlist.json"),
      JSON.stringify({
        boxDrawing: {},
        widthMath: {},
        extensionCoreImportCeiling: 1,
        extensionCoreImports: { "extensions/allowed.ts::../../core/allowed.ts": 1 },
        rootRuntimeFiles: [...BASELINE.rootRuntimeFiles, "core/too-big.ts"],
        oversizeLineCeilings: { "core/too-big.ts": 601 },
      }),
    );
    const increasedDebt = check(root);
    expect(increasedDebt.status).toBe(1);
    expect(increasedDebt.stderr).toContain("oversize advisory debt grew");
  });
});

describe("check-boundaries optional workspace ownership", () => {
  it("refuses a missing nested workspace declaration", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'optional workspace must declare "packages/extensions/core/*" and "packages/extensions/optional/*"',
    );
  });

  it("refuses a package directory without an owning manifest", () => {
    const root = boundaryTree();
    mkdirSync(join(root, "packages/extensions/optional/unowned"));
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("optional package has no owning package.json");
  });

  it("refuses a deep import from an optional package into root core", () => {
    const root = boundaryTree();
    addOptionalPackage(root, 'import "../../../../core/allowed.ts";\n');
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("optional package deep-imports root core");
    expect(result.stderr).toContain("@synthryn/sypi-coding-agent/extension-api");
  });

  it.each([
    "@synthryn/sypi-coding-agent",
    "@synthryn/sypi-coding-agent/dist/core/agent-session.js",
  ])("refuses product import %s outside the public extension SDK", (specifier) => {
    const root = boundaryTree();
    addOptionalPackage(root, `import ${JSON.stringify(specifier)};\n`);

    const result = check(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("optional package deep-imports product core");
    expect(result.stderr).toContain(specifier);
  });

  it.each([
    "@synthryn/sypi-coding-agent/extension-api",
    "@synthryn/sypi-coding-agent/extension-ui",
  ])("accepts supported optional package boundary %s", (specifier) => {
    const root = boundaryTree();
    addOptionalPackage(root, `import ${JSON.stringify(specifier)};\n`);

    expect(check(root).status).toBe(0);
  });

  it("refuses an import that escapes into a sibling optional package", () => {
    const root = boundaryTree();
    addOptionalPackage(root, 'import "../sibling/index.ts";\n');

    const result = check(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("optional package escapes its owning directory");
  });
});

describe("check-boundaries optional credential ownership", () => {
  it("accepts public extension API imports", () => {
    const root = boundaryTree();
    addOptionalPackage(
      root,
      'import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";\nexport const register = (_host: ExtensionAPI): void => {};\n',
    );
    expect(check(root).status).toBe(0);
  });

  it("refuses raw credential-store bindings", () => {
    const root = boundaryTree();
    addOptionalPackage(
      root,
      'import type {\n  CredentialStore,\n} from "@synthryn/sypi-ai";\nexport type Store = CredentialStore;\n',
    );
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('raw credential-store binding: "CredentialStore"');
    expect(result.stderr).toContain("use the opaque host capability");
  });

  it("refuses direct keyring access", () => {
    const root = boundaryTree();
    addOptionalPackage(root, 'import { Entry as Store } from "@napi-rs/keyring";\n');
    const result = check(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('OS keyring access: "@napi-rs/keyring"');
  });
});
