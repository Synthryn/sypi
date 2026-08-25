import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const workflow = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");

describe("release workflow", () => {
  it("rechecks the clean-start and migration contract before building artifacts", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      readonly scripts: Readonly<Record<string, string>>;
    };
    const command = manifest.scripts["acceptance:clean-start"];
    expect(command).toContain("test/coexistence.test.ts");
    expect(command).toContain("test/core-paths.test.ts");
    expect(command).toContain("test/state-paths.test.ts");
    expect(command).toContain("test/setup-lifecycle.test.ts");
    expect(command).toContain("test/migrations.test.ts");

    const acceptance = workflow.indexOf("npm run acceptance:clean-start");
    const build = workflow.indexOf("npm run build:binaries");
    expect(acceptance).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(acceptance);
  });

  it("starts only from an explicit dispatch and serializes a release ref", () => {
    expect(workflow).toMatch(/^on:\n  workflow_dispatch:/mu);
    expect(workflow).not.toMatch(/^  push:/mu);
    expect(workflow).toContain("group: release-${{ github.ref }}");
    expect(workflow).toContain("cancel-in-progress: false");
    expect(workflow).toContain("ci_receipt:");
    expect(workflow).toContain("required: true");
  });

  it("binds the declared version, tag, checkout, and workflow commit", () => {
    expect(workflow).toContain('tag="${GITHUB_REF_NAME}"');
    expect(workflow).toContain('declared="v$(node -p');
    expect(workflow).toContain('if [ "$tag" != "$declared" ]');
    expect(workflow).toContain('if [ "$commit" != "$GITHUB_SHA" ]');
    expect(workflow).toContain('git rev-parse --verify "refs/tags/$tag^{commit}"');
    expect(workflow).toContain('if [ "$tag_commit" != "$commit" ]');
  });

  it("reuses only a matching draft release", () => {
    const inspect = workflow.indexOf('gh release view "$version" --json targetCommitish,isDraft');
    const refresh = workflow.indexOf('gh release upload "$version" artifacts/* --clobber');
    const create = workflow.indexOf('gh release create "$version"');

    expect(inspect).toBeGreaterThan(-1);
    expect(workflow).toContain('if [ "$target_commit" != "$commit" ]');
    expect(workflow).toContain('if [ "$is_draft" != "true" ]');
    expect(refresh).toBeGreaterThan(inspect);
    expect(create).toBeGreaterThan(refresh);
    expect(workflow).toContain('--target "$commit"');
  });

  it("ships npm, the Homebrew formula, the binaries and the installer as one unit", () => {
    expect(workflow).not.toContain("inputs.publish_npm");
    expect(workflow).not.toContain("inputs.update_tap");
    expect(workflow).toContain("releases come from master");
    expect(workflow).toContain(
      "NPM_TOKEN is required - npm, the Homebrew formula, the binaries and the installer ship as one unit",
    );
    expect(workflow).not.toContain("TAP_TOKEN");
    expect(workflow).toContain("mkdir -p Formula");
    expect(workflow).toContain("cp artifacts/sypi.rb Formula/sypi.rb");
    expect(workflow).toContain('git push origin "HEAD:${GITHUB_REF_NAME}"');
    expect(workflow).toContain("git diff --cached --quiet");
    expect(workflow).toContain("Homebrew formula already matches");
  });
});
