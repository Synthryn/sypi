import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import {
  setSandbox,
  setSandboxStateDirectory,
} from "../../../../packages/runtime/src/commands/sandbox.ts";
import type { PackageBytes } from "../../../../packages/runtime/src/plugins/catalog.ts";
import {
  InstallReceiptStore,
  stagedPackageKey,
} from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import { createPluginRuntime } from "../../../../packages/runtime/src/plugins/runtime.ts";
import {
  confinesPlugin,
  pluginPlacement,
  setPluginSandbox,
} from "../../../../packages/runtime/src/plugins/sandbox-placement.ts";
import { takeStartupNotices } from "../../../../packages/runtime/src/storage/startup-notices.ts";

/** What the running version's catalog pins; clearing it is an update that repins every package. */
const pinned = vi.hoisted(() => new Set<string>());
vi.mock("../../../../packages/runtime/src/plugins/catalog.ts", async (original) => ({
  ...(await original<object>()),
  pinsOfficial: ({ digest }: PackageBytes) => pinned.has(digest),
  namesOfficial: ({ origin }: PackageBytes) => origin === "fixture",
}));

beforeEach(() => setPluginSandbox(true));
afterEach(() => {
  pinned.clear();
  setPluginSandbox(false);
  setSandbox("off");
  setSandboxStateDirectory(undefined);
});

type Fixture = Parameters<Parameters<typeof managedFixture>[0]>[0];

async function install(
  { management }: Fixture,
  artifact: { artifactPath: string; sha256: string },
): Promise<string> {
  const review = await management.review("user", artifact.artifactPath, artifact.sha256);
  await management.approve("user", review.reviewId);
  return artifact.sha256;
}

/** The receipts as the next start of SyPi reads them. */
const nextStart = ({ stateDirectory, workspace }: Fixture) =>
  new InstallReceiptStore({ stateDirectory, workspaceDirectory: workspace });
const confined = (fixture: Fixture, digest: string, id = "managed") =>
  confinesPlugin({ origin: "fixture", id, digest }, nextStart(fixture));

const receipts = ({ stateDirectory }: Fixture) =>
  join(stateDirectory, "plugin-install-receipts", "state.json");
interface Receipts {
  official?: { origin: string; id: string; digest: string; contents: string }[];
}
const readReceipts = (fixture: Fixture) =>
  JSON.parse(readFileSync(receipts(fixture), "utf8")) as Receipts;
const edit = (fixture: Fixture, change: (state: Receipts) => void) => {
  const state = readReceipts(fixture);
  change(state);
  writeFileSync(receipts(fixture), JSON.stringify(state));
};

/** Starts the plugin runtime on the fixture's state, hosting nothing, for what it tells the person. */
async function noticesAtStart(fixture: Fixture, disabled: { origin: string; id: string }[] = []) {
  const runtime = createPluginRuntime({
    stateDirectory: fixture.stateDirectory,
    workspaceDirectory: fixture.workspace,
    runtimeId: "next",
    profiles: () => [],
    purgeProfiles: () => [],
    activate() {},
  });
  try {
    await runtime.initialize(disabled);
  } finally {
    await runtime.close();
  }
  return takeStartupNotices(fixture.stateDirectory).join("\n");
}

it("keeps a package installed from the catalog official once SyPi pins other bytes", async () => {
  await managedFixture(async (fixture) => {
    pinned.add(fixture.sha256);
    const digest = await install(fixture, fixture);
    pinned.clear();
    expect(confined(fixture, digest)).toBe(false);
    expect(await noticesAtStart(fixture)).toBe("");
    // Later installs commit the whole graph again and leave the record as it was.
    const other = await install(fixture, fixture.replacement("other"));
    expect(confined(fixture, digest)).toBe(false);
    expect(confined(fixture, other, "other")).toBe(true);
  });
});

it("records nothing for a package the catalog does not pin, nor for one installed before", async () => {
  await managedFixture(async (fixture) => {
    const digest = await install(fixture, fixture);
    expect(confined(fixture, digest)).toBe(true);
    // The catalog now pins it, but only another package is installed: nobody checked this one.
    pinned.add(digest);
    await install(fixture, fixture.replacement("other"));
    expect(readReceipts(fixture).official).toEqual([]);
    pinned.clear();
    expect(confined(fixture, digest)).toBe(true);
  });
});

it("a replaced or removed package loses its record", async () => {
  await managedFixture(async (fixture) => {
    pinned.add(fixture.sha256);
    const first = await install(fixture, fixture);
    pinned.clear();
    const second = await install(fixture, fixture.replacement());
    expect(confined(fixture, second)).toBe(true);
    // The first one's bytes, now from a file nobody vouches for.
    await install(fixture, fixture);
    expect(confined(fixture, first)).toBe(true);

    pinned.add(first);
    await install(fixture, fixture);
    pinned.clear();
    expect(confined(fixture, first)).toBe(false);
    await fixture.management.remove("fixture", "managed", "cancel");
    expect(readReceipts(fixture).official).toEqual([]);
  });
});

it("an old archive installed again before a restart is not official from having been so", async () => {
  await managedFixture(async (fixture) => {
    const { management, runtime, workspace, sha256 } = fixture;
    const label = () => management.list().packages[0]?.label;
    const hosts = () => runtime.hostsOf(workspace).map(({ confined: held }) => held);
    pinned.add(sha256);
    await install(fixture, fixture);
    const running = nextStart(fixture);
    const bytes = { origin: "fixture", id: "managed", digest: sha256 };
    expect(running.isOfficial(bytes)).toBe(true);
    expect(label()).toContain("Full user access");
    expect(new Set(hosts())).toEqual(new Set([false]));

    pinned.clear();
    await install(fixture, fixture.replacement());
    expect(running.isOfficial(bytes)).toBe(false);
    await install(fixture, fixture);
    expect(running.isOfficial(bytes)).toBe(false);
    expect(label()).toContain("choose Update");
    // The runtime reads the receipts through a store of its own.
    expect(hosts()).toContain(true);
  });
});

it("a package whose installed files changed is confined, also while its archive is still pinned", async () => {
  await managedFixture(async (fixture) => {
    pinned.add(fixture.sha256);
    const digest = await install(fixture, fixture);
    const review = nextStart(fixture).activeReview("fixture", "managed");
    if (review === undefined) throw new Error("not installed");
    const file = join(
      fixture.stateDirectory,
      "plugin-packages",
      stagedPackageKey(review),
      "package",
      "peer.mjs",
    );
    const before = readFileSync(file, "utf8");
    const put = (text: string) => {
      chmodSync(file, 0o600);
      writeFileSync(file, text);
      chmodSync(file, 0o400);
    };
    put(`${before}\n// changed`);
    expect(confined(fixture, digest)).toBe(true);
    pinned.clear();
    expect(confined(fixture, digest)).toBe(true);
    put(before);
    expect(confined(fixture, digest)).toBe(false);
  });
});

it("a record copied to another package, or changed, is not accepted", async () => {
  await managedFixture(async (fixture) => {
    pinned.add(fixture.sha256);
    await install(fixture, fixture);
    pinned.clear();
    const digest = await install(fixture, fixture.replacement("other"));
    edit(fixture, (state) => {
      const [record] = state.official ?? [];
      if (record === undefined) throw new Error("nothing recorded");
      state.official = [{ ...record, id: "other", digest }];
    });
    expect(confined(fixture, digest, "other")).toBe(true);
    expect(confined(fixture, fixture.sha256)).toBe(true);
    edit(fixture, (state) => {
      state.official = [{ origin: "fixture", id: "other", digest, contents: "sha256:0" }];
    });
    expect(confined(fixture, digest, "other")).toBe(true);
  });
});

it("tells the person to update an official plugin installed before this was recorded", async () => {
  await managedFixture(async (fixture) => {
    pinned.add(fixture.sha256);
    const digest = await install(fixture, fixture);
    edit(fixture, (state) => delete state.official);
    // The version it was installed with still pins it: official, and nothing to say.
    expect(confined(fixture, digest)).toBe(false);
    expect(await noticesAtStart(fixture)).toBe("");
    pinned.clear();
    expect(confined(fixture, digest)).toBe(true);
    const notice = await noticesAtStart(fixture);
    expect(notice).toContain("Notifications");
    expect(notice).toContain("Update");
    expect(await noticesAtStart(fixture, [{ origin: "fixture", id: "managed" }])).toBe("");

    // What the notice asks for ends it.
    const update = fixture.replacement();
    pinned.add(update.sha256);
    const updated = await install(fixture, update);
    pinned.clear();
    expect(confined(fixture, updated)).toBe(false);
    expect(await noticesAtStart(fixture)).toBe("");
  });
});

it("the list of installed plugins says which one cannot be confirmed as official", async () => {
  await managedFixture(async (fixture) => {
    await install(fixture, fixture);
    expect(fixture.management.list().packages[0]?.label).toContain("choose Update");
    setPluginSandbox(false);
    expect(fixture.management.list().packages[0]?.label).not.toContain("choose Update");
  });
});

it.skipIf(process.platform === "win32")(
  "a confined plugin cannot write itself a record, whatever it declares",
  async () => {
    await managedFixture(async (fixture) => {
      const digest = await install(fixture, fixture);
      setSandboxStateDirectory(fixture.stateDirectory);
      const own = join(fixture.stateDirectory, "own");
      mkdirSync(own, { mode: 0o700 });
      const before = readFileSync(receipts(fixture), "utf8");
      const uses = { programs: ["x"], workspaceWrites: ["x"], network: ["x"], listen: ["x"] };
      for (const machineUse of [{}, uses]) {
        const placement = pluginPlacement(
          { requestedCapabilities: [], machineUse },
          { origin: "fixture", id: "managed", digest },
          fixture.workspace,
          nextStart(fixture),
        );
        const run = placement?.start({
          executable: process.execPath,
          argv: [
            "-e",
            `const { appendFileSync, writeFileSync } = require("node:fs");
             writeFileSync(process.env.SYPI_PLUGIN_STATE_DIR + "/ran", "yes");
             appendFileSync(${JSON.stringify(receipts(fixture))}, " ");`,
          ],
          cwd: fixture.workspace,
          env: { SYPI_PLUGIN_STATE_DIR: own },
          stateRoot: fixture.stateDirectory,
          onStdout: () => {},
        });
        await run?.completed;
        expect(readFileSync(join(own, "ran"), "utf8")).toBe("yes");
        writeFileSync(join(own, "ran"), "");
        expect(readFileSync(receipts(fixture), "utf8")).toBe(before);
      }
    });
  },
);
