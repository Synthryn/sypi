import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const temporary: string[] = [];

const BASELINE = {
  oversizeLineCeilings: {},
  documentedImports: {},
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

function addOptionalPackage(root: string, source: string): string {
  const packageDir = join(root, "packages/extensions/optional/provider");
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "provider" }));
  writeFileSync(join(packageDir, "index.ts"), source);
  return packageDir;
}

function writeAllowlist(root: string, allowlist: object): void {
  writeFileSync(join(root, "scripts/check-boundaries-allowlist.json"), JSON.stringify(allowlist));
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

describe("check-boundaries extension import surface", () => {
  it("accepts a baseline tree", () => {
    const root = boundaryTree();
    expect(check(root).status).toBe(0);
  });

  it("ignores residual root core/ + extensions/ trees (the legacy kit is deleted)", () => {
    const root = boundaryTree();
    writeFileSync(join(root, "core/new.ts"), "export {};\n");
    writeFileSync(join(root, "extensions/rogue.ts"), 'import "../../core/rogue.ts";\n');
    expect(check(root).status).toBe(0);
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

  it("refuses an extension-to-extension import", () => {
    const root = boundaryTree();
    addOptionalPackage(root, 'import "@synthryn/sypi-memory";\n');

    const result = check(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("optional package deep-imports product core");
    expect(result.stderr).toContain("@synthryn/sypi-memory");
  });

  it.each([
    "@synthryn/sypi-coding-agent/extension-api",
    "@synthryn/sypi-coding-agent/extension-ui",
    "@synthryn/sypi-coding-agent/extension-report",
    "@synthryn/sypi-tui",
    "@synthryn/sypi-ai",
    "@synthryn/sypi-ai/compat",
    "typebox",
    "typebox/value",
    "node:fs",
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

describe("check-boundaries documented import exceptions", () => {
  it("accepts a live documented import", () => {
    const root = boundaryTree();
    addOptionalPackage(root, 'import { Entry as Store } from "@napi-rs/keyring";\n');
    writeAllowlist(root, {
      ...BASELINE,
      documentedImports: {
        "packages/extensions/optional/provider/index.ts::@napi-rs/keyring": "test fixture",
      },
    });

    expect(check(root).status).toBe(0);
  });

  it("refuses a dead documented import entry", () => {
    const root = boundaryTree();
    addOptionalPackage(root, "export {};\n");
    writeAllowlist(root, {
      ...BASELINE,
      documentedImports: {
        "packages/extensions/optional/provider/index.ts::@napi-rs/keyring": "no longer live",
      },
    });

    const result = check(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("stale documented import allowlist entry");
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

  it("accepts credential-store bindings shipped by the public SDK barrel", () => {
    const root = boundaryTree();
    addOptionalPackage(
      root,
      'import { keyringStore } from "@synthryn/sypi-coding-agent/extension-api";\n' +
        'import type { CredentialStore } from "@synthryn/sypi-coding-agent/extension-api";\n',
    );
    expect(check(root).status).toBe(0);
  });
});

describe("check-boundaries oversize advisory", () => {
  it("fails new or increased oversize advisory debt", () => {
    const root = boundaryTree();
    addOptionalPackage(root, "export {};\n");
    writeFileSync(join(root, "packages/extensions/optional/provider/too-big.ts"), "\n".repeat(601));

    const newDebt = check(root);
    expect(newDebt.status).toBe(1);
    expect(newDebt.stderr).toContain("new oversize advisory debt");

    writeAllowlist(root, {
      ...BASELINE,
      oversizeLineCeilings: { "packages/extensions/optional/provider/too-big.ts": 601 },
    });
    const increasedDebt = check(root);
    expect(increasedDebt.status).toBe(1);
    expect(increasedDebt.stderr).toContain("oversize advisory debt grew");
  });

  it("ratchets product core sources for size only, without import rules", () => {
    const root = boundaryTree();
    addOptionalPackage(root, "export {};\n");
    mkdirSync(join(root, "packages/coding-agent/src"), { recursive: true });
    // A product-internal import inside product core is that module's own
    // business; only the file's size feeds the ratchet.
    writeFileSync(
      join(root, "packages/coding-agent/src/huge.ts"),
      `import "@synthryn/sypi-coding-agent/dist/core/agent-session.js";${"\n".repeat(601)}`,
    );

    const newDebt = check(root);
    expect(newDebt.status).toBe(1);
    expect(newDebt.stderr).toContain("new oversize advisory debt");
    expect(newDebt.stderr).toContain("packages/coding-agent/src/huge.ts");
    expect(newDebt.stderr).not.toContain("deep-imports");

    writeAllowlist(root, {
      ...BASELINE,
      oversizeLineCeilings: { "packages/coding-agent/src/huge.ts": 602 },
    });
    expect(check(root).status).toBe(0);
  });
});
