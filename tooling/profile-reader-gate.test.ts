import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript-compiler";
import { afterEach, describe, expect, it } from "vitest";
import { collectProfileReaderPaths, unreadProfileFields } from "./profile-reader-gate.ts";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function program(source: string): ts.Program {
  const directory = mkdtempSync(join(tmpdir(), "sypi-profile-reader-"));
  directories.push(directory);
  const path = join(directory, "reader.ts");
  writeFileSync(path, source);
  return ts.createProgram({
    rootNames: [path],
    options: { strict: true, target: ts.ScriptTarget.ES2022 },
  });
}

describe("profile reader gate", () => {
  it("counts typed profile property access, not an unrelated same-shaped object", () => {
    const reads = collectProfileReaderPaths(
      program(`
        interface Profile { providers?: { xai?: { clientId?: string } } }
        declare const profile: Profile | undefined;
        declare const unrelated: { providers?: { xai?: { clientId?: string } } };
        profile?.providers?.xai?.clientId;
        unrelated?.providers?.xai?.clientId;
      `),
    );
    expect(reads).toEqual(new Set(["providers", "providers.xai", "providers.xai.clientId"]));
  });

  it("reports a declared field when its typed reader is deleted", () => {
    const reads = collectProfileReaderPaths(
      program(`
        interface Profile { providers?: { xai?: { clientId?: string } } }
        declare const profile: Profile | undefined;
        profile?.providers?.xai;
      `),
    );
    expect(unreadProfileFields(["providers.xai.clientId"], reads)).toEqual([
      {
        path: "providers.xai.clientId",
        message:
          "profile reader gate: providers.xai.clientId is declared but no typed reader uses it" +
          " — remove it from the schema or read it through a typed reader (typed access or readExtConfig<T>)",
      },
    ]);
  });

  it("resolves readExtConfig type arguments with their profile scope", () => {
    const reads = collectProfileReaderPaths(
      program(`
        declare function readExtConfig<T>(raw: unknown, coercers: unknown, defaults: T, options: { scope: string }): T;
        readExtConfig<{ clientId: string }>({}, {}, { clientId: "default" }, { scope: "providers.xai" });
      `),
    );
    expect(reads).toEqual(new Set(["providers", "providers.xai", "providers.xai.clientId"]));
  });

  it("ignores a config call without scope options", () => {
    const reads = collectProfileReaderPaths(
      program(`
        declare function readExtConfig<T>(): T;
        readExtConfig<{ clientId: string }>();
      `),
    );
    expect(reads).toEqual(new Set());
  });
});
