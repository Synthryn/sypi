import { realpathSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { previewExternalImport } from "../../../../packages/runtime/src/profiles/external-import.ts";

interface Fixture {
  product: string;
  scope: "home" | "project";
  path: string;
  source: string;
}
const fixtures = JSON.parse(
  await readFile(new URL("../../../fixtures/import-discovery.json", import.meta.url), "utf8"),
) as Fixture[];
// Every fixture has an explicit expectation, so a changed fixture cannot silently skip a check.
const modelMapped = new Set([
  "home:.claude/settings.json",
  "project:.claude/settings.local.json",
  "home:.codex/config.toml",
  "home:.omp/agent/config.yml",
  "project:.omp/config.yml",
  "project:opencode.json",
  "project:opencode.jsonc",
]);
const neverExecuted = new Set(["home:.claude/settings.json"]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

it("previews each product's settings file without leaking values or changing the source", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  try {
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      const path = join(root, fixture.scope, fixture.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, fixture.source);
      const preview = await previewExternalImport(path);
      assert.ok(!JSON.stringify(preview).includes("synthetic-private-value"));
      assert.deepEqual(
        preview.servers,
        fixture.path === ".claude.json"
          ? [
              {
                id: "example",
                name: "example",
                enabled: false,
                transport: { kind: "stdio", command: "/usr/bin/example", argv: [] },
              },
            ]
          : [],
      );
      const key = `${fixture.scope}:${fixture.path}`;
      expect(preview.mapped.some((field) => field.startsWith("model →"))).toBe(
        modelMapped.has(key),
      );
      expect(preview.mapped.join(" ").includes("never executed")).toBe(neverExecuted.has(key));
      assert.ok(!JSON.stringify(preview).includes("never-run"));
      expect(hash(await readFile(path, "utf8"))).toBe(hash(fixture.source));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects YAML aliases, custom tags and excessive nesting", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  const path = join(root, "config.yml");
  try {
    for (const source of [
      "model: &a example/small\nother: *a\n",
      "model: !executable never-run\n",
      "model: [".concat("[".repeat(70), "0", "]".repeat(71)),
    ]) {
      await writeFile(path, source);
      await expect(previewExternalImport(path)).rejects.toThrow("source YAML");
      expect(await readFile(path, "utf8")).toBe(source);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses collection YAML keys without emitting private warnings and allows scalar mappings", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  const path = join(root, "config.yml");
  const warnings: Error[] = [];
  const onWarning = (warning: Error) => warnings.push(warning);
  process.on("warning", onWarning);
  try {
    await writeFile(path, "model: example/small\n");
    expect((await previewExternalImport(path)).mapped).toContain(
      "model → example/small (preview only; configure separately, not imported)",
    );
    for (const key of ["[synthetic-private-value]", "{private: synthetic-private-value}"]) {
      await writeFile(path, `? ${key}\n: ignored\nmodel: example/small\n`);
      await expect(previewExternalImport(path)).rejects.toThrow(
        "source YAML: use a mapping with scalar keys",
      );
    }
    // Let any queued process warning emit before asserting none occurred.
    await new Promise<void>((done) => process.nextTick(done));
    expect(warnings).toEqual([]);
  } finally {
    process.off("warning", onWarning);
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses YAML sources with more than one document and accepts a single mapping", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-yaml-documents-"));
  try {
    const path = join(root, "settings.yaml");
    await writeFile(path, "model: example/model\n");
    await expect(previewExternalImport(path)).resolves.toMatchObject({
      mapped: expect.arrayContaining([expect.stringContaining("example/model")]),
    });
    await writeFile(path, "model: example/model\n---\n: [unclosed\n");
    await expect(previewExternalImport(path)).rejects.toThrow("source YAML");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
