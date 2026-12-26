import { version } from "../../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { withFolders, type Window } from "./folder-runs.fixture.ts";
import { connectIn } from "./folder-mcp.fixture.ts";

// A package's install impact is worked out for the reviewing window's folder: its Skills, its
// connected MCP servers and whether that folder is still where it was.

const artifactPath = fileURLToPath(
  new URL(`../../../../.cache/catalog/sypi-goal-${version()}.tgz`, import.meta.url),
);
if (!existsSync(artifactPath))
  throw new Error(
    `missing ${artifactPath}\n` +
      "Install each plugin's dependencies (pnpm --dir plugins/<id> install --ignore-workspace --ignore-scripts --lockfile=false) " +
      "after `pnpm run build`, then run `node scripts/catalog.mjs`.",
  );
const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
const impact = async (window: Window) =>
  (await window.rpc("client.plugins.review", { artifactPath, sha256 }))[
    "requestImpact"
  ] as ControlObject;
const external = {
  status: "unobservable",
  reason: "selected external tool schemas are not captured by this comparison",
};

it("servers connected in a folder make its windows' install impact unobservable, not other folders'", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  try {
    await withFolders(async ({ folders, window }) => {
      const a = await window("window-a", folders.a);
      const b = await window("window-b", folders.b);
      await connectIn(b, "b-only", fixture.endpoint);
      await expect(impact(b)).resolves.toMatchObject(external);
      await expect(impact(a)).resolves.toMatchObject({ status: "estimated" });
      // The launch folder moving away leaves another folder's impact as it was.
      renameSync(folders.a, `${folders.a}-moved`);
      await expect(impact(b)).resolves.toMatchObject(external);
    });
  } finally {
    await fixture.close();
  }
});

const SKILL = "---\nname: reader\ndescription: Bounded guidance\n---\nRead me carefully.\n";

/**
 * The size of the first request, before the install, in a window of each folder. Both folders hold
 * the same Skill and only b's project selects it; a read of it is allowed in both, for good if `allowed`.
 */
async function sizesWithSkillInB(allowed: boolean) {
  const sizes = { a: 0, b: 0 };
  await withFolders(async ({ folders, keep, window }) => {
    const windows = {
      a: await window("window-a", folders.a),
      b: await window("window-b", folders.b),
    };
    if (allowed) keep.scope = "workspace";
    for (const name of ["a", "b"] as const) {
      mkdirSync(join(folders[name], "reader"));
      writeFileSync(join(folders[name], "reader", "SKILL.md"), SKILL);
      await expect(windows[name].run("read:reader/SKILL.md")).resolves.toBe("completed");
    }
    const profileId = (windows.b.opened["profile"] as ControlObject)["id"];
    const { revision } = await windows.b.rpc("client.skills.settings.get", { profileId });
    await windows.b.rpc("client.skills.settings.set", {
      scope: "project",
      expectedRevision: revision,
      selectedSkillIds: ["reader"],
    });
    for (const name of ["a", "b"] as const) {
      const shown = await impact(windows[name]);
      expect(shown).toMatchObject({ status: "estimated" });
      sizes[name] = (shown["before"] as ControlObject)["bytes"] as number;
    }
  });
  return sizes;
}

it("a Skill selected for one folder's project counts in that folder's install impact only", async () => {
  const { a, b } = await sizesWithSkillInB(true);
  expect(b - a).toBeGreaterThanOrEqual("Read me carefully.".length);
});

it("a selected Skill whose read was only allowed once is left out of the install impact", async () => {
  const { a, b } = await sizesWithSkillInB(false);
  expect(b).toBe(a);
});

it("a command grant kept for one folder lets its windows' install impact count commands", async () => {
  await withFolders(
    async ({ folders, window, restart }) => {
      const b = await window("window-b", folders.b);
      const profileId = (b.opened["profile"] as ControlObject)["id"];
      const shown = await b.rpc("client.profile.grants.list", { profileId });
      await b.rpc("client.command.grant.migrate", {
        profileId,
        sourceId: "node-here",
        selector: {
          family: "command",
          executable: realpathSync(process.execPath),
          cwd: { kind: "exact", path: "." },
          environmentDigest: createHash("sha256").update("[]").digest("hex"),
          mode: "exact",
          argv: ["--version"],
        },
        scope: { kind: "workspace", workspaceId: folders.b },
        incarnation: shown["incarnation"],
        expectedEpoch: shown["epoch"],
        highRiskConfirmed: false,
      });
      // Without a configured command policy, only a kept grant lets a run use commands.
      await restart(folders.a, null);
      const bytes = async (opened: Window) =>
        ((await impact(opened))["before"] as ControlObject)["bytes"];
      const inA = await bytes(await window("window-a", folders.a));
      const inB = await bytes(await window("window-b", folders.b));
      expect(inB).toBeGreaterThan(inA as number);
    },
    {
      commandGrants: [
        {
          id: "node-here",
          executable: realpathSync(process.execPath),
          directory: ".",
          requireUserApproval: false,
        },
      ],
    },
  );
});
