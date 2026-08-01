import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const gallery = readJson("gallery.json");
const packageJson = readJson("package.json");

function readJson(path) {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

void test("gallery metadata describes every packaged theme", () => {
  const packagedFiles = new Set(packageJson.files);
  assert.ok(packagedFiles.has("gallery.json"));
  assert.equal(new Set(gallery.themes.map((theme) => theme.name)).size, gallery.themes.length);

  for (const theme of gallery.themes) {
    assert.match(theme.name, /^[a-z][a-z0-9-]*$/u);
    assert.equal(typeof theme.label, "string");
    assert.ok(theme.label.length > 0);
    assert.equal(theme.family, "dark");
    assert.equal(theme.depth, "truecolor");
    assert.equal(theme.pair, null);
    assert.deepEqual(theme.accessibility.backgrounds, ["#000000", "#303030"]);
    assert.equal(theme.accessibility.contrast, "pending-profile-audit");
    assert.equal(theme.accessibility.colorVision, "pending-profile-audit");
    assert.deepEqual(theme.accessibility.nonColorCues, ["fixture-label", "fixture-position"]);
    assert.equal(readJson(theme.file).name, theme.name);
  }
});

void test("gallery preview fixtures reference known themes and renderable roles", () => {
  const themes = new Map(gallery.themes.map((theme) => [theme.name, theme]));
  assert.equal(
    new Set(gallery.previewFixtures.map((fixture) => fixture.id)).size,
    gallery.previewFixtures.length,
  );

  for (const fixture of gallery.previewFixtures) {
    const theme = themes.get(fixture.theme);
    assert.ok(theme, `${fixture.id} names an unknown theme`);
    assert.equal(theme.previewFixture, fixture.id);
    assert.equal(fixture.viewport.columns, 20);
    assert.ok(fixture.viewport.rows > 0);
    assert.ok(fixture.regions.length > 0);

    const colors = readJson(theme.file).colors;
    for (const region of fixture.regions) {
      assert.match(region.id, /^[a-z][a-z0-9-]*$/u);
      assert.ok(Object.hasOwn(colors, region.role), `${region.id} has no ${region.role} role`);
      assert.ok(["foreground", "background"].includes(region.kind));
      assert.equal(region.kind === "background", region.role.endsWith("Bg"));
    }
  }
});
