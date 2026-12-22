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
}, 30_000);

it("a Skill selected for one folder's project counts in that folder's install impact only", async () => {
  await withFolders(async ({ folders, window }) => {
    mkdirSync(join(folders.b, "reader"));
    writeFileSync(
      join(folders.b, "reader", "SKILL.md"),
      "---\nname: reader\ndescription: Bounded guidance\n---\nRead b carefully.\n",
    );
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const profileId = (b.opened["profile"] as ControlObject)["id"];
    const { revision } = await b.rpc("client.skills.settings.get", { profileId });
    await b.rpc("client.skills.settings.set", {
      scope: "project",
      expectedRevision: revision,
      selectedSkillIds: ["reader"],
    });
    // The selected Skill's snapshot needs a read grant this runtime does not hold, so b's
    // impact cannot be worked out; a selects nothing and is estimated.
    await expect(impact(b)).resolves.toMatchObject({
      status: "unobservable",
      reason: "selected Skill request snapshot unavailable",
    });
    await expect(impact(a)).resolves.toMatchObject({ status: "estimated" });
  });
}, 30_000);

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
}, 30_000);
