import { realpathSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import {
  discoverImportCandidates,
  previewExternalImport,
  previewImportCandidate,
} from "./external-import.ts";

interface Fixture {
  product: string;
  scope: "home" | "project";
  path: string;
  source: string;
  unsupported?: boolean;
}
const fixtures = JSON.parse(
  await readFile(
    new URL("../../../../tests/fixtures/import-discovery.json", import.meta.url),
    "utf8",
  ),
) as Fixture[];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

it("discovers fixed source shapes and previews only the selected independent copy without changing source hashes", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  const roots = { home: join(root, "home"), project: join(root, "project") };
  try {
    for (const fixture of fixtures) {
      const path = join(roots[fixture.scope], fixture.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, fixture.source);
    }
    const candidates = await discoverImportCandidates(roots);
    expect(candidates).toHaveLength(fixtures.length);
    expect(fixtures.length).toBeGreaterThan(0);
    for (const fixture of fixtures) {
      const path = join(roots[fixture.scope], fixture.path);
      const candidate = candidates.find((item) => item.path === path);
      assert.ok(candidate);
      expect(candidate.product).toBe(fixture.product);
      expect(candidate.version).toBe("unversioned; shape only");
      if (fixture.unsupported) {
        assert.equal(candidate.status, "unsupported");
        await assert.rejects(previewImportCandidate(candidate), /No settings translated/u);
      } else {
        assert.equal(candidate.status, "ready");
        const preview = await previewImportCandidate(candidate);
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
        if (fixture.source.includes('"model"') || fixture.source.startsWith("model:"))
          assert.ok(preview.mapped.some((field) => field.startsWith("model →")));
        if (fixture.source.includes("never-run")) {
          assert.ok(preview.mapped.join(" ").includes("never executed"));
          assert.ok(!JSON.stringify(preview).includes("never-run"));
        }
      }
      expect(hash(await readFile(path, "utf8"))).toBe(hash(fixture.source));
    }
    expect(JSON.stringify(candidates)).not.toContain("synthetic-private-value");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("reports malformed and unknown settings without exposing values or translating future versions", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  const fixture = fixtures[0];
  assert.ok(fixture);
  const path = join(root, fixture.path);
  try {
    await mkdir(dirname(path), { recursive: true });
    for (const [source, status] of [
      ["{", "malformed"],
      ['{"version":999,"model":"synthetic-private-value"}', "unknown"],
      ['{"futureSetting":"synthetic-private-value"}', "unknown"],
    ] as const) {
      await writeFile(path, source);
      const candidates = await discoverImportCandidates({
        home: root,
        project: join(root, "absent"),
      });
      expect(candidates).toHaveLength(1);
      const candidate = candidates[0];
      assert.ok(candidate);
      expect(candidate.status).toBe(status);
      expect(JSON.stringify(candidates)).not.toContain("synthetic-private-value");
      await expect(previewImportCandidate(candidate)).rejects.toThrow("No settings translated");
      expect(await readFile(path, "utf8")).toBe(source);
    }
    await writeFile(path, '{"model":"example/small"}');
    const [selected] = await discoverImportCandidates({
      home: root,
      project: join(root, "absent"),
    });
    await writeFile(path, '{"version":999,"model":"example/small"}');
    assert.ok(selected);
    await expect(previewImportCandidate(selected)).rejects.toThrow("unknown explicit version");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects YAML aliases custom tags excessive nesting and symbolic source paths", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  const fixture = fixtures.find((item) => item.path.endsWith(".yml"));
  assert.ok(fixture);
  const path = join(root, fixture.path);
  try {
    await mkdir(dirname(path), { recursive: true });
    for (const source of [
      "model: &a example/small\nother: *a\n",
      "model: !executable never-run\n",
      "model: [".concat("[".repeat(70), "0", "]".repeat(71)),
    ]) {
      await writeFile(path, source);
      const [candidate] = await discoverImportCandidates({
        home: root,
        project: join(root, "absent"),
      });
      expect(candidate?.status).toBe("malformed");
      expect(await readFile(path, "utf8")).toBe(source);
    }
    await rm(path);
    await symlink(path, path);
    const [linked] = await discoverImportCandidates({ home: root, project: join(root, "absent") });
    expect(linked?.status).not.toBe("ready");
    await rm(dirname(path), { recursive: true });
    await symlink(root, dirname(path), "junction");
    const [parent] = await discoverImportCandidates({ home: root, project: join(root, "absent") });
    expect(parent?.status).toBe("unsupported");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses a discovered parent replaced by an outside symlink while allowing a nested control", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  const home = join(root, "home");
  const outside = join(root, "outside");
  const fixture = fixtures.find((item) => item.path.endsWith(".yml"));
  assert.ok(fixture);
  const path = join(home, fixture.path);
  try {
    await mkdir(dirname(path), { recursive: true });
    await mkdir(outside);
    await writeFile(path, "model: example/small\n");
    await writeFile(join(outside, "config.yml"), "model: outside/private\n");
    const [candidate] = await discoverImportCandidates({
      home,
      project: join(root, "absent"),
    });
    assert.ok(candidate);
    expect(candidate.status).toBe("ready");
    expect((await previewImportCandidate(candidate)).mapped).toContain(
      "model → example/small (preview only; configure separately, not imported)",
    );
    await rename(dirname(path), join(root, "original"));
    await symlink(outside, dirname(path), "junction");
    await expect(previewImportCandidate(candidate)).rejects.toThrow(/source:/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses collection YAML keys without emitting private warnings and allows scalar mappings", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-discovery-"));
  const fixture = fixtures.find((item) => item.path.endsWith(".yml"));
  assert.ok(fixture);
  const path = join(root, fixture.path);
  const warnings: Error[] = [];
  const onWarning = (warning: Error) => warnings.push(warning);
  process.on("warning", onWarning);
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "model: example/small\n");
    const [candidate] = await discoverImportCandidates({
      home: root,
      project: join(root, "absent"),
    });
    assert.ok(candidate);
    expect((await previewImportCandidate(candidate)).mapped).toContain(
      "model → example/small (preview only; configure separately, not imported)",
    );
    for (const key of ["[synthetic-private-value]", "{private: synthetic-private-value}"]) {
      await writeFile(path, `? ${key}\n: ignored\nmodel: example/small\n`);
      const [malformed] = await discoverImportCandidates({
        home: root,
        project: join(root, "absent"),
      });
      expect(malformed?.status).toBe("malformed");
      expect(JSON.stringify(malformed)).not.toContain("synthetic-private-value");
      await expect(previewImportCandidate(candidate)).rejects.toThrow(
        "source YAML: use a mapping with scalar keys",
      );
      await expect(previewExternalImport(path)).rejects.toThrow(
        "source YAML: use a mapping with scalar keys",
      );
    }
    // Let any queued process warning emit before asserting none occurred.
    await new Promise<void>((resolve) => process.nextTick(resolve));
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
