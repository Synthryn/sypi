import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PrivatePluginManagement } from "../../../../packages/runtime/src/service/plugin-management.ts";
import * as placements from "../../../../packages/runtime/src/plugins/thread-placement.ts";
import { createPluginRuntime } from "../../../../packages/runtime/src/plugins/runtime.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";

let runs = 0;
const BUILD = "build-1";
const LONG = { timeout: 60_000 };
const PROFILES = ["profile", "other", "third"];
const CHANGED = /changed since they were reviewed/u;

const stateDir = (root: string, profileId: string) =>
  join(
    root,
    createHash("sha256")
      .update(JSON.stringify(["runtime", profileId, "fixture", "managed", "managed"]))
      .digest("hex"),
  );

type Fixture = Parameters<Parameters<typeof managedFixture>[0]>[0];

/** First boot starts every host eagerly and records what it described; the callback then reboots from that. */
async function afterFirstBoot(
  check: (context: {
    fixture: Fixture;
    launched: () => string[];
    reboot: (build?: string, workspace?: string) => Promise<ReturnType<typeof createPluginRuntime>>;
    record: (profileId: string, workspace?: string) => string;
    run: (
      dispatcher: PluginCommandDispatcher,
      profileId: string,
    ) => Promise<{ status: string; output?: unknown }>;
  }) => Promise<void>,
) {
  const started: string[] = [];
  const real = placements.threadPlacement;
  const spy = vi.spyOn(placements, "threadPlacement").mockImplementation((options) => {
    const placement = real(options);
    return {
      start(launch) {
        started.push(launch.env["SYPI_PLUGIN_STATE_DIR"] ?? "");
        return placement.start(launch);
      },
    };
  });
  try {
    await managedFixture(
      async (fixture) => {
        const { management, runtime, profiles, artifactPath, sha256, stateDirectory } = fixture;
        profiles.push({
          profileId: "third",
          configRevision: "third-config",
          config: {},
          permissions: ["state.read"],
          packages: [{ origin: "fixture", packageId: "managed", enabled: true }],
        });
        for (const profile of profiles) profile.permissions = ["state.read"];
        await management.approve(
          "user",
          (await management.review("user", artifactPath, sha256)).reviewId,
          "profile",
        );
        await runtime.close();
        const record = (profileId: string, workspace = fixture.workspace) =>
          join(
            stateDir(stateDirectory, profileId),
            `.sypi-reviewed-${createHash("sha256").update(workspace).digest("hex").slice(0, 16)}.json`,
          );
        for (const profileId of PROFILES) expect(existsSync(record(profileId))).toBe(true);
        started.length = 0;
        const reopened: { close(): Promise<void> }[] = [];
        try {
          await check({
            fixture,
            launched: () =>
              started.map((dir) => PROFILES.find((id) => dir.endsWith(stateDir("", id))) ?? dir),
            record,
            reboot: async (build = BUILD, workspace = fixture.workspace) => {
              const next = createPluginRuntime({
                stateDirectory,
                workspaceDirectory: workspace,
                runtimeId: "runtime",
                grants: fixture.journal.grants,
                consent: {
                  enforcement: fixture.consent.enforcement,
                  request: () => Promise.resolve(false),
                },
                build,
                idleStopMinutes: () => 60,
                hosted: () => true,
                profiles: () => profiles,
                purgeProfiles: () => profiles.map(({ profileId }) => profileId),
                activate() {},
              });
              reopened.push(next);
              await next.initialize([]);
              return next;
            },
            run: async (dispatcher, profileId) => {
              const found = dispatcher
                .discover({ profileId: profileId })
                .find(({ descriptor }) => descriptor.kind === "command");
              if (!found) throw new Error("command missing");
              const configRevision =
                profiles.find((item) => item.profileId === profileId)?.configRevision ?? "";
              return dispatcher.invoke(
                { registrationId: found.registrationId, expectedRevision: found.revision },
                {},
                {
                  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
                  profileId,
                  configRevision,
                  submissionId: `run-${profileId}-${runs++}`,
                  clientId: "user",
                  admittedConfig: {},
                  permissionCeiling: [],
                },
              ).completed;
            },
          });
        } finally {
          for (const next of reopened) await next.close();
        }
      },
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      undefined,
      { build: BUILD, idleStopMinutes: () => 60 },
    );
  } finally {
    spy.mockRestore();
  }
}

it(
  "boots recorded packages without starting any worker and still lists their contributions",
  async () => {
    await afterFirstBoot(async ({ launched, reboot }) => {
      const next = await reboot();
      expect(launched()).toEqual([]);
      for (const profileId of PROFILES) {
        const kinds = next.dispatcher
          .discover({ profileId: profileId })
          .map(({ descriptor }) => descriptor.kind);
        expect(kinds).toEqual(expect.arrayContaining(["command", "view", "observer"]));
      }
    });
  },
  LONG.timeout,
);

it(
  "a call starts only the host it reaches",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, run }) => {
      const next = await reboot();
      const result = await run(next.dispatcher, "other");
      expect(result.status).toBe("completed");
      expect(launched()).toEqual(["other"]);
    });
  },
  LONG.timeout,
);

it(
  "an event wakes only the host that subscribed to it",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, run, fixture }) => {
      const next = await reboot();
      const generation = new PrivatePluginManagement({
        stateDirectory: fixture.stateDirectory,
        workspaceDirectory: fixture.workspace,
        host: next.host,
      }).list().generation;
      next.events.publish({
        origin: { profileId: "profile", configRevision: "config", submissionId: "operation" },
        admittedConfig: {},
        event: {
          phase: "run.settled",
          eventId: "event-1",
          revision: "1",
          outcome: "completed",
          relatedId: "event-1",
          subject: { kind: "none" },
          context: {
            kind: "operation",
            scope: {
              runtimeId: "runtime",
              historyId: "history",
              sessionId: "session",
              profileId: "profile",
              configRevision: "config",
              generation,
              operationId: "operation",
              runId: "run",
            },
          },
        },
      });
      await vi.waitFor(() => expect(launched()).toEqual(["profile"]), { timeout: 8000 });
      await vi.waitFor(
        async () => {
          const result = await run(next.dispatcher, "profile");
          expect(JSON.stringify(result.output)).toContain("event-1");
        },
        { timeout: 8000 },
      );
      expect(launched()).toEqual(["profile"]);
    });
  },
  LONG.timeout,
);

it(
  "a worker that describes other contributions than were recorded is refused and the record dropped",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, run, record }) => {
      const real = ProcessPluginHost.start.bind(ProcessPluginHost);
      // The package now declares one contribution fewer than was recorded, as after an update.
      const start = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
        const argv = [...input.argv];
        argv[3] = JSON.stringify((JSON.parse(argv[3] ?? "[]") as unknown[]).slice(1));
        return real({ ...input, argv });
      });
      try {
        const next = await reboot();
        expect(launched()).toEqual([]);
        await expect(run(next.dispatcher, "profile")).rejects.toThrow(CHANGED);
        expect(existsSync(record("profile"))).toBe(false);
        await next.close();
        start.mockRestore();
        await reboot();
        expect(launched().filter((id) => id === "profile")).toHaveLength(2);
      } finally {
        start.mockRestore();
      }
    });
  },
  LONG.timeout,
);

it(
  "a missing or corrupt record starts eagerly and is written again",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record }) => {
      rmSync(record("profile"));
      writeFileSync(record("other"), "{ not json", { mode: 0o600 });
      const next = await reboot();
      expect(launched().toSorted()).toEqual(["other", "profile"]);
      for (const profileId of ["profile", "other"]) {
        const saved: unknown = JSON.parse(readFileSync(record(profileId), "utf8"));
        expect(saved).toMatchObject({ version: 1, descriptors: expect.any(Array) });
      }
      expect(next.dispatcher.discover({ profileId: "third" }).length).toBeGreaterThan(0);
    });
  },
  LONG.timeout,
);

it(
  "a package that subscribes to nothing is recorded once it describes and then rests",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record }) => {
      const real = ProcessPluginHost.start.bind(ProcessPluginHost);
      // Without an observer the package never subscribes, so only its describe can write the record.
      const start = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
        const argv = [...input.argv];
        argv[3] = JSON.stringify(
          (JSON.parse(argv[3] ?? "[]") as { kind?: unknown }[]).filter(
            ({ kind }) => kind !== "observer",
          ),
        );
        return real({ ...input, argv });
      });
      try {
        rmSync(record("profile"));
        const first = await reboot();
        expect(launched()).toEqual(["profile"]);
        const saved: unknown = JSON.parse(readFileSync(record("profile"), "utf8"));
        expect(saved).toMatchObject({ version: 1, subscriptions: [] });
        await first.close();
        await reboot();
        expect(launched()).toEqual(["profile"]);
      } finally {
        start.mockRestore();
      }
    });
  },
  LONG.timeout,
);

it(
  "a record made under another configuration revision is not trusted",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, fixture }) => {
      const profile = fixture.profiles.find(({ profileId }) => profileId === "other");
      if (!profile) throw new Error("profile missing");
      profile.configRevision = "other-config-2";
      await reboot();
      expect(launched()).toEqual(["other"]);
    });
  },
  LONG.timeout,
);

it(
  "a record made by another build is not trusted",
  async () => {
    await afterFirstBoot(async ({ launched, reboot }) => {
      await reboot("build-2");
      expect(launched().toSorted()).toEqual([...PROFILES].toSorted());
    });
  },
  LONG.timeout,
);

it(
  "closing with hosts still at rest starts no worker and leaves nothing running",
  async () => {
    await afterFirstBoot(async ({ launched, reboot }) => {
      const next = await reboot();
      await next.close();
      expect(launched()).toEqual([]);
      expect(await next.resources()).toEqual([]);
    });
  },
  LONG.timeout,
);

interface Saved {
  key: { reviewSha: string; profileId: string; workspaceId: string };
  descriptors: { kind: string }[];
}
const saved = (path: string): Saved => JSON.parse(readFileSync(path, "utf8")) as Saved;

it(
  "a record kept from before an update is not trusted for the updated package",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record, fixture }) => {
      const before = `${record("profile")}.before`;
      copyFileSync(record("profile"), before);
      const next = await reboot();
      const management = new PrivatePluginManagement({
        stateDirectory: fixture.stateDirectory,
        workspaceDirectory: fixture.workspace,
        host: next.host,
      });
      const update = fixture.replacement("managed", undefined, "0.2.0");
      await management.approve(
        "user",
        (await management.review("user", update.artifactPath, update.sha256)).reviewId,
        "profile",
      );
      await next.close();
      const oldSha = saved(before).key.reviewSha;
      expect(oldSha).not.toBe(saved(record("other")).key.reviewSha);
      // The update dropped the record; one that survived it (a copy, a failed delete) must not count.
      copyFileSync(before, record("profile"));
      const started = launched().length;
      await reboot();
      expect(launched().slice(started)).toEqual(["profile"]);
      expect(saved(record("profile")).key.reviewSha).toBe(saved(record("other")).key.reviewSha);
    });
  },
  LONG.timeout,
);

it(
  "a record made for another folder is not trusted",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record, fixture }) => {
      const elsewhere = join(fixture.workspace, "..", "elsewhere");
      mkdirSync(elsewhere);
      await reboot(BUILD, elsewhere);
      expect(launched().toSorted()).toEqual([...PROFILES].toSorted());
      for (const profileId of PROFILES)
        expect(saved(record(profileId, elsewhere)).key.workspaceId).toBe(elsewhere);
    });
  },
  LONG.timeout,
);

it(
  "folders sharing a state directory keep their own records and each wakes lazily",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record, fixture }) => {
      const elsewhere = join(fixture.workspace, "..", "elsewhere");
      mkdirSync(elsewhere);
      await (await reboot(BUILD, elsewhere)).close();
      for (const profileId of PROFILES) {
        expect(saved(record(profileId)).key.workspaceId).toBe(fixture.workspace);
        expect(saved(record(profileId, elsewhere)).key.workspaceId).toBe(elsewhere);
      }
      const started = launched().length;
      await (await reboot()).close();
      await (await reboot(BUILD, elsewhere)).close();
      expect(launched().slice(started)).toEqual([]);
    });
  },
  LONG.timeout,
);

it(
  "a record left under the old single file name is ignored",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record }) => {
      const legacy = join(dirname(record("profile")), ".sypi-reviewed.json");
      copyFileSync(record("profile"), legacy);
      rmSync(record("profile"));
      await reboot();
      expect(launched()).toEqual(["profile"]);
      expect(existsSync(record("profile"))).toBe(true);
    });
  },
  LONG.timeout,
);

it(
  "a record made for another profile is not trusted",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record, fixture }) => {
      const mine = fixture.profiles.find(({ profileId }) => profileId === "profile");
      const other = fixture.profiles.find(({ profileId }) => profileId === "other");
      if (!mine || !other) throw new Error("profile missing");
      // Same revision, so only the profile tells the two records apart.
      other.configRevision = mine.configRevision;
      copyFileSync(record("profile"), record("other"));
      await reboot();
      expect(launched()).toEqual(["other"]);
      expect(saved(record("other")).key.profileId).toBe("other");
    });
  },
  LONG.timeout,
);

it(
  "a record with one invalid descriptor is refused whole",
  async () => {
    await afterFirstBoot(async ({ launched, reboot, record }) => {
      const tampered = saved(record("profile"));
      const count = tampered.descriptors.length;
      tampered.descriptors = [...tampered.descriptors, { kind: "not-a-contribution" }];
      writeFileSync(record("profile"), JSON.stringify(tampered), { mode: 0o600 });
      await reboot();
      expect(launched()).toEqual(["profile"]);
      expect(saved(record("profile")).descriptors).toHaveLength(count);
    });
  },
  LONG.timeout,
);
