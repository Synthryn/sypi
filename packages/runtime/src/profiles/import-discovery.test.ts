import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { discoverImportCandidates, previewImportCandidate } from "./external-import.ts";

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
  const root = await mkdtemp(join(tmpdir(), "sypi-discovery-"));
  const roots = { home: join(root, "home"), project: join(root, "project") };
  try {
    for (const fixture of fixtures) {
      const path = join(roots[fixture.scope], fixture.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, fixture.source);
    }
    const candidates = await discoverImportCandidates(roots);
    expect(candidates).toHaveLength(fixtures.length);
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
        assert.ok(preview.servers.every((server) => !server.enabled));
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
  const root = await mkdtemp(join(tmpdir(), "sypi-discovery-"));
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
  const root = await mkdtemp(join(tmpdir(), "sypi-discovery-"));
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
    await symlink(root, dirname(path));
    const [parent] = await discoverImportCandidates({ home: root, project: join(root, "absent") });
    expect(parent?.status).toBe("unsupported");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
