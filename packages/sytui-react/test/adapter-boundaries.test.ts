import { createElement, useEffect } from "react";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  REACT_EXPERIMENT_COMPATIBILITY,
  reactPrimitive,
  tryMountReact,
  type ReactAdapterResult,
} from "../src/index.ts";
import { equalityProjector, reactShell } from "./fixtures/equality-corpus.ts";

interface PackageMetadata {
  readonly name: string;
  readonly version: string;
  readonly private?: boolean;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
}

function requireResult<Value>(result: ReactAdapterResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requirePackageMetadata(value: unknown): PackageMetadata {
  if (!isRecord(value)) throw new Error("package metadata must be an object");
  const name = value.name;
  const version = value.version;
  const privatePackage = value.private;
  if (typeof name !== "string" || typeof version !== "string") {
    throw new Error("package metadata identity is invalid");
  }
  if (privatePackage !== undefined && typeof privatePackage !== "boolean") {
    throw new Error("package metadata private flag is invalid");
  }
  return {
    name,
    version,
    private: privatePackage,
    dependencies: stringRecord(value.dependencies),
    devDependencies: stringRecord(value.devDependencies),
    peerDependencies: stringRecord(value.peerDependencies),
  };
}

function stringRecord(value: unknown): Readonly<Record<string, string>> {
  if (value === undefined) return Object.freeze({});
  if (!isRecord(value)) throw new Error("dependency metadata must be an object");
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") throw new Error("dependency versions must be strings");
    result[key] = item;
  }
  return Object.freeze(result);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readMetadata(path: string): Promise<PackageMetadata> {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  return requirePackageMetadata(parsed);
}

async function sourceText(directory: string): Promise<string> {
  const names = (await readdir(directory)).filter((name) => name.endsWith(".ts"));
  const files = await Promise.all(names.map((name) => readFile(join(directory, name), "utf8")));
  return files.join("\n");
}

function RenderFailureComponent({ invalid }: Readonly<{ readonly invalid: boolean }>) {
  if (invalid) throw new Error("render failed");
  return reactShell("stable", "sidebar");
}

function InitialProjectionFailureComponent({
  onCleanup,
}: Readonly<{ readonly onCleanup: () => void }>) {
  useEffect(() => onCleanup, [onCleanup]);
  return reactPrimitive("text", { id: 1n, text: "stable" });
}

describe("SyTUI React experiment boundaries", () => {
  it("pins one compatible React and reconciler pair and remains private experimental", async () => {
    const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const manifest = await readMetadata(join(packageRoot, "package.json"));
    const reconciler = await readMetadata(
      join(packageRoot, "..", "..", "node_modules", "react-reconciler", "package.json"),
    );

    expect(REACT_EXPERIMENT_COMPATIBILITY).toEqual({
      maturity: "experimental",
      publishable: false,
      react: "19.2.8",
      reconciler: "0.33.0",
      rendererApi: "react-reconciler/public-host-config",
    });
    expect(manifest).toMatchObject({
      name: "@sytui/react",
      version: "0.0.0",
      private: true,
      peerDependencies: { react: "19.2.8", "react-reconciler": "0.33.0" },
      devDependencies: { react: "19.2.8", "react-reconciler": "0.33.0" },
    });
    expect(reconciler).toMatchObject({
      name: "react-reconciler",
      version: "0.33.0",
      peerDependencies: { react: "^19.2.0" },
    });
    expect(manifest.dependencies).not.toHaveProperty("react-dom");
    expect(manifest.devDependencies).not.toHaveProperty("react-dom");
  });

  it("has no DOM shim, terminal authority, or private reconciler import", async () => {
    const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const source = await sourceText(join(packageRoot, "src"));

    expect(source).not.toMatch(/react-dom|jsdom|happy-dom/u);
    expect(source).not.toMatch(/\bdocument\b|\bwindow\b/u);
    expect(source).not.toMatch(/node:tty|process\.(?:stdout|stderr)|\\x1b/u);
    expect(source).not.toMatch(/react-reconciler\/(?:cjs|src|reflection)/u);
    expect(source).toContain('from "react-reconciler"');
    expect(source).toContain('from "react-reconciler/constants.js"');
  });

  it("rejects unsupported host elements without a partial transaction", () => {
    const result = tryMountReact(createElement("div", null, "not a terminal primitive"), {
      project: equalityProjector,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "react-adapter-render-failed", redacted: true },
    });
  });

  it("cleans the host when the initial projection fails", () => {
    let cleanupCount = 0;
    const result = tryMountReact(
      createElement(InitialProjectionFailureComponent, {
        onCleanup: () => {
          cleanupCount += 1;
        },
      }),
      {
        project: () => {
          throw new Error("projection failed");
        },
      },
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "react-adapter-project-failed", redacted: true },
    });
    expect(cleanupCount).toBe(1);
  });

  it("retains the last transaction when an update cannot project", () => {
    const mounted = requireResult(
      tryMountReact(reactShell("stable", "sidebar"), { project: equalityProjector }),
    );
    const committed = mounted.transaction;
    const result = mounted.update(reactShell("invalid", "sidebar", "unsupported"));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "react-adapter-project-failed", redacted: true },
    });
    expect(mounted.snapshot).toMatchObject({
      status: "failed",
      revision: 1n,
      transaction: committed,
    });
    mounted.dispose();
  });

  it("retains the last transaction when a component render fails", () => {
    const mounted = requireResult(
      tryMountReact(createElement(RenderFailureComponent, { invalid: false }), {
        project: equalityProjector,
      }),
    );
    const committed = mounted.transaction;
    const result = mounted.update(createElement(RenderFailureComponent, { invalid: true }));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "react-adapter-render-failed", redacted: true },
    });
    expect(mounted.snapshot).toMatchObject({
      status: "failed",
      revision: 1n,
      transaction: committed,
    });
    mounted.dispose();
  });

  it("rejects unsafe props and post-dispose updates with typed errors", () => {
    const unsafe = tryMountReact(reactPrimitive("text", { id: 1n, text: Number.NaN }), {
      project: equalityProjector,
    });
    expect(unsafe).toMatchObject({
      ok: false,
      error: { code: "react-adapter-render-failed", redacted: true },
    });

    const mounted = requireResult(
      tryMountReact(reactShell("stable", "sidebar"), { project: equalityProjector }),
    );
    expect(mounted.dispose()).toEqual({ ok: true, value: null });
    expect(mounted.update(reactShell("late", "sidebar"))).toMatchObject({
      ok: false,
      error: { code: "react-adapter-disposed", redacted: true },
    });
  });

  it("rejects callback props instead of silently dropping them", () => {
    const result = tryMountReact(
      reactPrimitive("text", { id: 1n, text: "action", onActivate: () => undefined }),
      { project: equalityProjector },
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "react-adapter-render-failed",
        redacted: true,
        received: ["<ReactHostError>"],
      },
    });
  });

  it("redacts sensitive values through the shared accessibility projection", () => {
    const mounted = requireResult(
      tryMountReact(
        reactPrimitive("input", {
          id: 1n,
          value: "secret-value",
          semantics: {
            role: "textbox",
            name: "secret input",
            sensitive: true,
            state: { disabled: false, selected: false },
          },
        }),
        { project: equalityProjector },
      ),
    );

    expect(JSON.stringify(mounted.transaction?.projected.accessibility)).not.toContain(
      "secret-value",
    );
    mounted.dispose();
  });
});
