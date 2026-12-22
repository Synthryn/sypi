import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import { expect, it, afterAll } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { parseRuntimeCatalog } from "../../../../packages/runtime/src/provisioning/catalog.ts";
import { RuntimeProvisioner } from "../../../../packages/runtime/src/provisioning/provision.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const URL_RG = "https://tools.example.test/rg-14.1.1.tgz";

function archive(content: string): Buffer {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "sypi-rg-"));
  temporaryRoots.push(dir);
  const source = join(dir, "src");
  mkdirSync(join(source, "rg-14.1.1"), { recursive: true });
  writeFileSync(join(source, "rg-14.1.1/rg"), content, { mode: 0o755 });
  const file = join(dir, "rg.tgz");
  createSync({ gzip: true, file, cwd: source, portable: true }, ["rg-14.1.1"]);
  return readFileSync(file);
}

function setup(served: Buffer, pinned: Buffer = served) {
  const calls: string[] = [];
  const fetcher = async (input: string | URL | Request) => {
    calls.push(input instanceof Request ? input.url : String(input));
    return new Response(new Uint8Array(served));
  };
  const home = mkdtempSync(join(tmpdir(), "sypi-prov-"));
  temporaryRoots.push(home);
  const provisioner = new RuntimeProvisioner({
    root: join(realpathSync(home), "runtimes"),
    fetcher,
  });
  const catalog = parseRuntimeCatalog([
    {
      platform: `${process.platform}-${process.arch}`,
      plan: {
        kind: "rg",
        version: "14.1.1",
        entry: "rg",
        steps: [
          {
            adapter: "download",
            artifact: {
              url: URL_RG,
              sha256: createHash("sha256").update(pinned).digest("hex"),
              size: pinned.length,
            },
            archive: "tgz",
            stripComponents: 1,
            path: ".",
          },
        ],
      },
    },
  ]);
  return { calls, provisioner, catalog };
}

const managed = (kind: string) => ({ runtimes: [{ kind, range: "14.x", managed: true }] });

it("review discloses the download without fetching; approval provisions exactly the disclosed pin", async () => {
  const bytes = archive("#!/bin/sh\necho rg\n");
  const env = setup(bytes);
  await managedFixture(
    async ({ management, replacement }) => {
      const artifact = replacement("managed", undefined, "0.1.1", managed("rg"));
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      expect(review.provisioning?.unavailable).toEqual([]);
      const disclosure = review.provisioning?.lines.join("\n") ?? "";
      expect(disclosure).toContain(URL_RG);
      expect(disclosure).toContain(createHash("sha256").update(bytes).digest("hex"));
      expect(env.calls).toEqual([]);
      expect(env.provisioner.installed()).toEqual([]);
      await management.approve("user", review.reviewId);
      expect(env.calls).toEqual([URL_RG]);
      expect(env.provisioner.installed().map(({ kind, version }) => [kind, version])).toEqual([
        ["rg", "14.1.1"],
      ]);
      expect(management.list().packages).toHaveLength(1);
    },
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    { provisioner: env.provisioner, catalog: env.catalog },
  );
}, 20_000);

it("a download that does not match the pin refuses the install and leaves nothing activated", async () => {
  const env = setup(archive("tampered"), archive("#!/bin/sh\necho pinned\n"));
  await managedFixture(
    async ({ management, replacement }) => {
      const artifact = replacement("managed", undefined, "0.1.1", managed("rg"));
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      await expect(management.approve("user", review.reviewId)).rejects.toThrow(
        /pinned (digest|size)|larger than the pinned size|smaller than the pinned size/u,
      );
      expect(env.provisioner.installed()).toEqual([]);
      expect(management.list().packages).toEqual([]);
    },
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    { provisioner: env.provisioner, catalog: env.catalog },
  );
}, 20_000);

it("a managed runtime with no pin is disclosed as unavailable and approval is refused", async () => {
  const env = setup(archive("x"));
  await managedFixture(
    async ({ management, replacement }) => {
      const artifact = replacement("managed", undefined, "0.1.1", managed("python"));
      const review = await management.review("user", artifact.artifactPath, artifact.sha256);
      expect(review.provisioning).toEqual({
        lines: [],
        unavailable: [`python 14.x on ${process.platform}-${process.arch}`],
      });
      await expect(management.approve("user", review.reviewId)).rejects.toThrow(
        `Notifications needs a runtime SyPi can't install here: python 14.x on ${process.platform}-${process.arch}.`,
      );
      expect(env.calls).toEqual([]);
      expect(management.list().packages).toEqual([]);
    },
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    { provisioner: env.provisioner, catalog: env.catalog },
  );
}, 20_000);
